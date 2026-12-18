import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  FileCode,
  FileText,
  Flame,
  FolderDown,
  Hourglass,
  Image as ImageIcon,
  Link as LinkIcon,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Users,
  Utensils,
} from 'lucide-react';
import {
  ObsidianRecipe,
  ParsedIngredient,
  RecipeStep,
  ObsidianCallout,
} from '../types';
import {
  serializeRecipeToObsidianMarkdown,
  parseObsidianRecipeMarkdown,
} from '../utils/markdownParser';
import {
  saveImageToVaultAssetsCollisionSafe,
  cleanImageReference,
  type SaveImageDeps,
  type SessionAssetRunner,
  type VaultAssetScope,
} from '../utils/vaultAssets';
import {
  extractImageReferences,
  validateRecipeAssetReferences,
} from '../utils/assetReferences';
import { classifyAssetReference } from '../utils/assetProvenance';
import { resolveNewRecipeVaultPath } from '../core/vaultPath';
import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from '../application/aiSelection';
import { useVaultAssetScope } from '../hooks/VaultAssetScopeContext';
import { useVaultImage } from '../hooks/useVaultImage';
import {
  LOCAL_RECIPE_IMAGE_PLACEHOLDER
} from '../utils/imageHelper';
import { STARTER_IMAGE_PATH_LIST } from '../data/starterImageAssets';

export interface RecipeGrabberWorkspaceProps {
  onClose: () => void;
  onSaveRecipe: (recipe: ObsidianRecipe) => Promise<void> | void;
  onOpenInEditor?: (recipe: ObsidianRecipe) => void;
  folderHandle?: any;
  /** Injected asset save dependencies (asset boundary + binary downloader) from the shell. */
  imageService?: SaveImageDeps;
  /** Session-bound composite asset+recipe runner supplied by the App shell. */
  runSessionAsset?: SessionAssetRunner;
  /** Optional pre-filled URL (e.g. a handoff from Ask My Kitchen web discovery). */
  initialUrl?: string;
  network: NetworkAdapter;
}

export interface RecipeGrabberModalProps extends RecipeGrabberWorkspaceProps {
  isOpen: boolean;
}

interface GrabbedRecipeData {
  title: string;
  description: string;
  cuisine: string;
  category: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  prepTime: string;
  cookTime: string;
  totalTime: string;
  servings?: number;
  yieldLabel?: string;
  calories?: string | number;
  rating: number;
  ratingSource?: 'imported' | 'personal';
  ratingExplicit?: boolean;
  source: string;
  sourceUrl?: string;
  image?: string;
  tags: string[];
  ingredients: ParsedIngredient[];
  instructions: RecipeStep[];
  callouts: ObsidianCallout[];
  notes?: string;
  rawMarkdown: string;
  extractionStatus?: 'complete' | 'incomplete';
  extractionIssues?: string[];
  ingredientChoices?: GrabbedIngredientChoice[];
}

export interface GrabbedIngredientChoiceOption {
  label: string;
  ingredients: ParsedIngredient[];
}

export interface GrabbedIngredientChoice {
  label: string;
  options: GrabbedIngredientChoiceOption[];
}

const SAMPLE_RECIPES = [
  {
    label: 'Serious Eats Crispy Potatoes',
    icon: '🥔',
    url: 'https://www.seriouseats.com/the-best-crispy-roast-potatoes-recipe',
  },
  {
    label: "Sally's Chocolate Chip Cookies",
    icon: '🍪',
    url: 'https://sallysbakingaddiction.com/chewy-chocolate-chip-cookies/',
  },
  {
    label: 'BBC Good Food Carbonara',
    icon: '🍝',
    url: 'https://www.bbcgoodfood.com/recipes/ultimate-spaghetti-carbonara',
  },
  {
    label: 'Authentic Pad Thai',
    icon: '🍜',
    url: 'https://hot-thai-kitchen.com/best-pad-thai/',
  },
];

/**
 * Percent-encodes residual HTML metacharacters in an already validated URL.
 * WHATWG URL canonicalization handles most of these, but apostrophes can
 * remain in paths; encoding all four keeps React URL attributes inert and
 * preserves URL semantics.
 */
function escapeUrlAttributeMetaCharacters(value: string): string {
  return value.replace(
    /[<>"']/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Validates and canonicalizes an untrusted outbound link or remote image URL.
 * Only canonical http(s) URLs survive; original untrusted strings never reach
 * an href/src attribute directly.
 */
export function canonicalHttpUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return escapeUrlAttributeMetaCharacters(parsed.href);
  } catch {
    return null;
  }
}

/**
 * Resolves a preview <img> source through an explicit allowlist:
 * - canonical http(s) remote URLs;
 * - exact approved bundled Starter image paths;
 * - active Vault-scope-owned or application temporary-preview blob URLs.
 * Local Vault references are only rendered after the active asset scope
 * resolves them to an owned object URL; raw local/data/foreign URLs are not
 * rendered and instead fall back to the truthful no-photograph state.
 */
export function resolveSafePreviewImageUrl(
  candidate: string | null | undefined,
  assetScope?: VaultAssetScope | null,
): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  const safeCandidate = escapeUrlAttributeMetaCharacters(trimmed);

  const remote = canonicalHttpUrl(safeCandidate);
  if (remote) return remote;

  const exactApproved = STARTER_IMAGE_PATH_LIST.find((entry) => entry === safeCandidate);
  if (exactApproved) return escapeUrlAttributeMetaCharacters(exactApproved);

  const kind = classifyAssetReference(safeCandidate, assetScope ?? null).kind;
  if (kind === 'scope-owned-blob' || kind === 'temporary-preview-blob') {
    return escapeUrlAttributeMetaCharacters(safeCandidate);
  }
  return null;
}

/**
 * Sanitizes an editable image reference before it enters the shared async
 * image resolver hook (or its Vault asset lookup). Remote URLs are
 * canonicalized; approved bundled paths and authorized scope/temporary blob
 * URLs are retained; local Vault references are normalized for the resolver;
 * everything else is withheld. The returned string is safe to pass onward and
 * still requires `resolveSafePreviewImageUrl` at the final src sink.
 */
export function resolveSafePreviewImageReference(
  imageRef: string | null | undefined,
  assetScope?: VaultAssetScope | null,
): string | undefined {
  if (typeof imageRef !== 'string') return undefined;
  const trimmed = imageRef.trim();
  if (!trimmed) return undefined;
  const safeInput = escapeUrlAttributeMetaCharacters(trimmed);

  const remote = canonicalHttpUrl(safeInput);
  if (remote) return remote;

  const exactApproved = STARTER_IMAGE_PATH_LIST.find((entry) => entry === safeInput);
  if (exactApproved) return escapeUrlAttributeMetaCharacters(exactApproved);

  const kind = classifyAssetReference(safeInput, assetScope ?? null).kind;
  if (
    kind === 'scope-owned-blob' ||
    kind === 'temporary-preview-blob' ||
    kind === 'vault-local'
  ) {
    return safeInput;
  }
  return undefined;
}

function hostnameOf(value: string | null): string {
  const canonical = canonicalHttpUrl(value);
  if (!canonical) return '';
  try {
    return new URL(canonical).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function stripWikilinkMarkup(value: string | undefined): string {
  return (value || '').replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1');
}

function normalizeDifficulty(value: unknown): 'Easy' | 'Medium' | 'Hard' {
  return value === 'Easy' || value === 'Medium' || value === 'Hard' ? value : 'Medium';
}

function normalizeGrabbedIngredient(raw: any): ParsedIngredient | null {
  if (!raw || typeof raw !== 'object') return null;
  const original =
    typeof raw.original === 'string'
      ? raw.original
      : typeof raw.name === 'string'
        ? raw.name
        : '';
  if (!original.trim()) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name : original.trim();
  return {
    ...raw,
    original,
    name,
    ...(typeof raw.amount === 'number' || raw.amount === null ? { amount: raw.amount } : {}),
    ...(typeof raw.unit === 'string' ? { unit: raw.unit } : {}),
    ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
  } as ParsedIngredient;
}

function normalizeIngredientChoices(raw: unknown): GrabbedIngredientChoice[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const choices = raw
    .map((choice: any): GrabbedIngredientChoice | null => {
      if (!choice || typeof choice !== 'object' || !Array.isArray(choice.options)) return null;
      const options = choice.options
        .map((option: any): GrabbedIngredientChoiceOption | null => {
          if (!option || typeof option !== 'object' || !Array.isArray(option.ingredients)) return null;
          const ingredients = option.ingredients
            .map(normalizeGrabbedIngredient)
            .filter((ingredient: ParsedIngredient | null): ingredient is ParsedIngredient => Boolean(ingredient));
          if (ingredients.length === 0) return null;
          return {
            label:
              typeof option.label === 'string' && option.label.trim()
                ? option.label.trim()
                : 'Option',
            ingredients,
          };
        })
        .filter((option: GrabbedIngredientChoiceOption | null): option is GrabbedIngredientChoiceOption => Boolean(option));
      if (options.length < 2) return null;
      return {
        label:
          typeof choice.label === 'string' && choice.label.trim()
            ? choice.label.trim()
            : 'Ingredient choice',
        options,
      };
    })
    .filter((choice: GrabbedIngredientChoice | null): choice is GrabbedIngredientChoice => Boolean(choice));
  return choices.length > 0 ? choices : undefined;
}

function normalizeGrabbedRecipe(raw: GrabbedRecipeData): GrabbedRecipeData {
  return {
    ...raw,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'Untitled Recipe',
    description: typeof raw.description === 'string' ? raw.description : '',
    cuisine: typeof raw.cuisine === 'string' ? raw.cuisine : 'General',
    category: typeof raw.category === 'string' ? raw.category : 'Main Course',
    difficulty: normalizeDifficulty(raw.difficulty),
    prepTime: typeof raw.prepTime === 'string' ? raw.prepTime : '',
    cookTime: typeof raw.cookTime === 'string' ? raw.cookTime : '',
    totalTime: typeof raw.totalTime === 'string' ? raw.totalTime : '',
    servings:
      typeof raw.servings === 'number' && Number.isFinite(raw.servings) && raw.servings > 0
        ? raw.servings
        : undefined,
    yieldLabel:
      typeof raw.yieldLabel === 'string' && raw.yieldLabel.trim()
        ? raw.yieldLabel.trim()
        : undefined,
    rating: typeof raw.rating === 'number' && Number.isFinite(raw.rating) ? raw.rating : 0,
    source: typeof raw.source === 'string' ? raw.source : '',
    image: typeof raw.image === 'string' ? raw.image : '',
    tags: Array.isArray(raw.tags) ? raw.tags : ['food/recipes'],
    ingredients: Array.isArray(raw.ingredients) ? raw.ingredients : [],
    instructions: Array.isArray(raw.instructions) ? raw.instructions : [],
    callouts: Array.isArray(raw.callouts) ? raw.callouts : [],
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    rawMarkdown: typeof raw.rawMarkdown === 'string' ? raw.rawMarkdown : '',
    extractionStatus: raw.extractionStatus === 'incomplete' ? 'incomplete' : 'complete',
    extractionIssues: Array.isArray(raw.extractionIssues)
      ? raw.extractionIssues.filter((issue): issue is string => typeof issue === 'string' && Boolean(issue.trim()))
      : [],
    ingredientChoices: normalizeIngredientChoices(raw.ingredientChoices),
  };
}

/** True when the canonical Markdown contains a Vault-local image reference. */
function markdownHasVaultLocalReference(markdown: string): boolean {
  if (!markdown) return false;
  try {
    // Break DOM-derived taint before shared Markdown/image-reference helpers.
    const safeMarkdown = escapeUrlAttributeMetaCharacters(markdown);
    return extractImageReferences(safeMarkdown).some(
      (entry) =>
        classifyAssetReference(cleanImageReference(entry.reference, { decode: false })).kind ===
        'vault-local',
    );
  } catch {
    return true;
  }
}

/** True when an image reference needs the Vault asset downloader/writer. */
function imageRequiresAssetWrite(imageRef: string, saveToAssets: boolean): boolean {
  const clean = imageRef.trim();
  if (!saveToAssets || !clean) return false;
  return !/^assets\//i.test(clean);
}

export function RecipeGrabberWorkspace({
  onClose,
  onSaveRecipe,
  onOpenInEditor,
  folderHandle,
  imageService,
  runSessionAsset,
  initialUrl,
  network,
}: RecipeGrabberWorkspaceProps) {
  const assetScope = useVaultAssetScope();
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const importRequestRef = useRef(0);
  const importInFlightRef = useRef(false);
  const operationLockRef = useRef<'save' | 'editor' | null>(null);

  const [inputMode, setInputMode] = useState<'url' | 'text'>('url');
  const [urlInput, setUrlInput] = useState(initialUrl || '');
  const [textInput, setTextInput] = useState('');
  const [isExtracting, setIsExtracting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isOpeningEditor, setIsOpeningEditor] = useState(false);
  const [loadingStep, setLoadingStep] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [wafBlockedUrl, setWafBlockedUrl] = useState<string | null>(null);

  // Extracted Result State
  const [grabbedData, setGrabbedData] = useState<GrabbedRecipeData | null>(null);
  const [previewTab, setPreviewTab] = useState<'visual' | 'markdown'>('visual');
  const [selectedChoices, setSelectedChoices] = useState<Record<number, number | null>>({});

  // Editable Form fields on grabbed data
  const [editTitle, setEditTitle] = useState('');
  const [editCuisine, setEditCuisine] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editServings, setEditServings] = useState<number | undefined>(undefined);
  const [editPrepTime, setEditPrepTime] = useState('');
  const [editCookTime, setEditCookTime] = useState('');
  const [editDifficulty, setEditDifficulty] = useState<'Easy' | 'Medium' | 'Hard'>('Medium');
  const [editImage, setEditImage] = useState('');
  const [saveImageToAssets, setSaveImageToAssets] = useState(true);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);

  const busy = isExtracting || isSaving || isOpeningEditor;
  const stage: 'import' | 'review' = grabbedData ? 'review' : 'import';
  const previewImageRef = editImage.trim();
  const safePreviewImageInput = resolveSafePreviewImageReference(
    previewImageRef,
    assetScope,
  );
  const previewImageUrl = useVaultImage(
    safePreviewImageInput,
    LOCAL_RECIPE_IMAGE_PLACEHOLDER,
    folderHandle,
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      importRequestRef.current += 1;
    };
  }, []);

  // Pre-fill a discovered URL (handoff from Ask My Kitchen) when provided; this
  // reuses the existing Grab Recipe entry point and its full security/pipeline.
  // Standalone usage (no initialUrl) is unchanged.
  useEffect(() => {
    if (!initialUrl) return;
    importRequestRef.current += 1;
    importInFlightRef.current = false;
    setInputMode('url');
    setUrlInput(initialUrl);
    setGrabbedData(null);
    setTextInput('');
    setErrorMsg(null);
    setErrorCode(null);
    setWafBlockedUrl(null);
    setSelectedChoices({});
    setIsExtracting(false);
    setLoadingStep('');
    setPreviewTab('visual');
  }, [initialUrl]);

  useEffect(() => {
    setImageLoadFailed(false);
  }, [previewImageRef]);

  // Entering the workspace or moving between import and review should present
  // the new stage at the top of the main scroll region.
  useEffect(() => {
    const root = workspaceRef.current;
    if (root && typeof root.scrollIntoView === 'function') {
      root.scrollIntoView({ block: 'start' });
    }
  }, [stage]);

  const isIncomplete = grabbedData?.extractionStatus === 'incomplete';
  const ingredientChoices = grabbedData?.ingredientChoices ?? [];
  const choicesResolved =
    ingredientChoices.length === 0 ||
    ingredientChoices.every((choice, index) => {
      const selected = selectedChoices[index];
      return selected !== undefined && selected !== null && selected >= 0 && selected < choice.options.length;
    });
  const resolvedIngredients = useMemo(() => {
    if (!grabbedData) return [];
    if (ingredientChoices.length === 0) return grabbedData.ingredients;
    const combined: ParsedIngredient[] = [...grabbedData.ingredients];
    ingredientChoices.forEach((choice, choiceIndex) => {
      const selected = selectedChoices[choiceIndex];
      if (selected !== undefined && selected !== null && selected >= 0 && selected < choice.options.length) {
        combined.push(...choice.options[selected].ingredients);
      }
    });
    return combined;
  }, [grabbedData, ingredientChoices, selectedChoices]);

  const displayTitle = editTitle.trim() || 'Untitled Recipe';
  const displayCuisine = editCuisine.trim() || 'General';
  const displayCategory = editCategory.trim() || 'Main Course';
  const displayServings =
    editServings !== undefined && Number.isFinite(editServings) && editServings > 0
      ? grabbedData?.yieldLabel && editServings === grabbedData.servings
        ? grabbedData.yieldLabel
        : `${editServings} ${editServings === 1 ? 'serving' : 'servings'}`
      : grabbedData?.yieldLabel?.trim() || '—';
  const sourceHref =
    canonicalHttpUrl(grabbedData?.sourceUrl) ??
    canonicalHttpUrl(grabbedData?.source);
  const sourceLabel =
    (grabbedData?.source || '').trim() || hostnameOf(sourceHref) || 'Imported source';
  const safeWafUrl = canonicalHttpUrl(wafBlockedUrl);
  const safePreviewImageUrl = resolveSafePreviewImageUrl(previewImageUrl, assetScope);
  const errorAlertTitle = wafBlockedUrl
    ? 'WAF / Bot Protection Blocked Fetch'
    : errorCode === 'FETCH_TIMEOUT'
      ? 'Website Timed Out'
      : errorCode === 'NETWORK_ERROR' || errorCode === 'PROVIDER_FAILURE'
        ? 'Website or Provider Unavailable'
        : errorCode === 'SOURCE_TOO_LARGE'
          ? 'Website Response Too Large'
          : errorCode === 'INVALID_URL'
            ? 'Import Source Not Accepted'
            : errorCode === 'EXTRACTION_FAILED'
              ? 'Recipe Could Not Be Extracted'
              : 'Extraction Error';

  const buildUpdatedRecipeData = (finalImagePath?: string): Partial<ObsidianRecipe> => {
    if (!grabbedData) throw new Error('No grabbed recipe available');
    const cleanTitle = editTitle.trim() || 'Untitled Recipe';
    const fileName = `${cleanTitle.replace(/[/\\?%*:|"<>]/g, '').trim() || 'Untitled Recipe'}.md`;
    const resolvedImage =
      finalImagePath !== undefined ? finalImagePath.trim() : editImage.trim();
    const hasImportedRating =
      (typeof grabbedData.rating === 'number' && grabbedData.rating > 0) ||
      Boolean(grabbedData.ratingSource);
    const fallbackSource = inputMode === 'url' ? urlInput.trim() : '';
    const sourceAttribution =
      (grabbedData.source || fallbackSource || 'Web Grabber').trim() || 'Web Grabber';
    const yieldLabelPreserved =
      grabbedData.yieldLabel &&
      (editServings === undefined || editServings === grabbedData.servings)
        ? grabbedData.yieldLabel.trim()
        : undefined;
    const persistedServings = yieldLabelPreserved ? undefined : editServings;

    return {
      title: cleanTitle,
      fileName,
      // NEW recipe: default to the connected vault root (no nested Food/Recipes/).
      filePath: resolveNewRecipeVaultPath(fileName),
      cuisine: editCuisine.trim() || 'General',
      category: editCategory.trim() || 'Main Course',
      difficulty: editDifficulty,
      servings: persistedServings,
      ...(yieldLabelPreserved ? { yieldLabel: yieldLabelPreserved } : {}),
      prepTime: editPrepTime.trim() || undefined,
      cookTime: editCookTime.trim() || undefined,
      totalTime: grabbedData.totalTime.trim() || undefined,
      ...(hasImportedRating
        ? {
            rating: grabbedData.rating,
            ratingExplicit: true,
            ratingSource: grabbedData.ratingSource ?? 'imported',
          }
        : { rating: 0 }),
      calories: grabbedData.calories,
      source: sourceAttribution,
      image: resolvedImage || undefined,
      tags: grabbedData.tags.length > 0 ? grabbedData.tags : ['food/recipes'],
      ingredients: resolvedIngredients,
      instructions: grabbedData.instructions,
      callouts: grabbedData.callouts,
      description: grabbedData.description.trim() || undefined,
      notes: (grabbedData.notes || '').trim() || undefined,
      lastModified: new Date().toISOString().split('T')[0],
    };
  };

  const markdownPreview = useMemo(() => {
    if (!grabbedData) return '';
    const recipeData = buildUpdatedRecipeData();
    return serializeRecipeToObsidianMarkdown(recipeData);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    grabbedData,
    resolvedIngredients,
    editTitle,
    editCuisine,
    editCategory,
    editDifficulty,
    editServings,
    editPrepTime,
    editCookTime,
    editImage,
    urlInput,
  ]);

  const constructFinalRecipe = (finalImagePath?: string): ObsidianRecipe => {
    const updatedRecipeData = buildUpdatedRecipeData(finalImagePath);
    const finalMarkdown = serializeRecipeToObsidianMarkdown(updatedRecipeData);
    return parseObsidianRecipeMarkdown(
      finalMarkdown,
      updatedRecipeData.fileName!,
      updatedRecipeData.filePath!,
    );
  };

  const handleGrabRecipe = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (importInFlightRef.current) return;
    setErrorMsg(null);
    setErrorCode(null);
    setWafBlockedUrl(null);

    const trimmedUrl = urlInput.trim();
    const trimmedText = textInput.trim();

    if (inputMode === 'url' && !trimmedUrl) {
      setErrorMsg('Please enter a valid recipe website URL.');
      return;
    }

    if (inputMode === 'text' && !trimmedText) {
      setErrorMsg('Please paste recipe text or HTML content.');
      return;
    }

    const requestId = ++importRequestRef.current;
    importInFlightRef.current = true;
    setIsExtracting(true);
    setLoadingStep('Connecting to website source & extracting recipe data...');

    try {
      const isHtmlText =
        trimmedText.includes('<') &&
        (trimmedText.includes('</') ||
          trimmedText.includes('/>') ||
          trimmedText.includes('<html') ||
          trimmedText.includes('<body') ||
          trimmedText.includes('<div') ||
          trimmedText.includes('<script'));
      const response = await network.post<{
        success: boolean;
        status?: 'complete' | 'incomplete';
        code?: string;
        error?: string;
        message?: string;
        issues?: string[];
        recipe: GrabbedRecipeData;
      }>(
        '/api/grab-recipe',
        {
          url: inputMode === 'url' ? trimmedUrl : undefined,
          rawText: inputMode === 'text' && !isHtmlText ? trimmedText : undefined,
          html: inputMode === 'text' && isHtmlText ? trimmedText : undefined,
        },
        await buildAiSelectionRequestOptions(),
      );

      if (!mountedRef.current || requestId !== importRequestRef.current) return;

      const data = response.data;
      const incompleteRecovered =
        Boolean(data?.recipe && typeof data.recipe === 'object') &&
        (data?.status === 'incomplete' || data?.code === 'INCOMPLETE_EXTRACTION');

      if ((!response.ok || !data?.success) && !incompleteRecovered) {
        const isWaf =
          data?.code === 'WAF_PROTECTION_BLOCKED' ||
          data?.error === 'WAF_PROTECTION_BLOCKED' ||
          response.status === 403;
        const failureCode =
          data?.code ||
          (isWaf
            ? 'WAF_PROTECTION_BLOCKED'
            : response.status === 504
              ? 'FETCH_TIMEOUT'
              : response.status === 413
                ? 'SOURCE_TOO_LARGE'
                : response.status === 502
                  ? 'NETWORK_ERROR'
                  : response.status === 422
                    ? 'EXTRACTION_FAILED'
                    : null);
        if (isWaf) {
          setWafBlockedUrl(trimmedUrl);
        }
        const failure = new Error(
          isWaf
            ? data?.message ||
                'This recipe website is protected by automated bot protection (Cloudflare / Akamai).'
            : data?.error || 'Failed to extract recipe from website.',
        ) as Error & { code?: string | null };
        failure.code = failureCode;
        throw failure;
      }

      if (!data.recipe || typeof data.recipe !== 'object') {
        throw new Error('The source did not return a recipe. Check the link or paste the recipe directly.');
      }

      const recipe = normalizeGrabbedRecipe({
        ...data.recipe,
        extractionStatus:
          data.recipe.extractionStatus ?? (incompleteRecovered ? 'incomplete' : 'complete'),
        extractionIssues:
          data.recipe.extractionIssues ??
          data.issues ??
          [],
      });
      if (!mountedRef.current || requestId !== importRequestRef.current) return;
      const resolvedSourceUrl =
        canonicalHttpUrl(recipe.sourceUrl) ??
        canonicalHttpUrl(recipe.source) ??
        (inputMode === 'url' ? canonicalHttpUrl(trimmedUrl) : null) ??
        undefined;
      setGrabbedData({ ...recipe, sourceUrl: resolvedSourceUrl });
      setSelectedChoices({});
      setEditTitle(recipe.title || 'Untitled Recipe');
      setEditCuisine(recipe.cuisine || 'General');
      setEditCategory(recipe.category || 'Main Course');
      setEditServings(recipe.servings);
      setEditPrepTime(recipe.prepTime || '');
      setEditCookTime(recipe.cookTime || '');
      setEditDifficulty(recipe.difficulty || 'Medium');
      setEditImage(recipe.image || '');
      setSaveImageToAssets(true);
      setPreviewTab('visual');
    } catch (err: any) {
      if (!mountedRef.current || requestId !== importRequestRef.current) return;
      setErrorCode(typeof err?.code === 'string' ? err.code : null);
      setErrorMsg(
        err.message ||
          'An error occurred while grabbing the recipe. Check the URL and try again.',
      );
    } finally {
      if (requestId === importRequestRef.current) {
        importInFlightRef.current = false;
        if (mountedRef.current) {
          setIsExtracting(false);
          setLoadingStep('');
        }
      }
    }
  };

  const handleApplySample = (sampleUrl: string) => {
    if (busy) return;
    setInputMode('url');
    setUrlInput(sampleUrl);
    setErrorMsg(null);
    setErrorCode(null);
    setWafBlockedUrl(null);
  };

  const switchToPasteMode = (leaveReview = false) => {
    importRequestRef.current += 1;
    importInFlightRef.current = false;
    if (leaveReview) {
      setGrabbedData(null);
      setSelectedChoices({});
      setPreviewTab('visual');
    }
    setInputMode('text');
    setErrorMsg(null);
    setErrorCode(null);
    setWafBlockedUrl(null);
  };

  const processImageSave = async (
    titleToUse: string,
    imageSrc: string,
    deps: SaveImageDeps,
  ): Promise<string> => {
    const cleanSrc = imageSrc.trim();
    if (!saveImageToAssets || !cleanSrc) {
      return cleanSrc;
    }
    // If it's already an Assets/ path, keep it
    if (/^assets\//i.test(cleanSrc)) {
      return cleanSrc;
    }
    try {
      setLoadingStep('Saving food image to the Vault Assets/ folder...');
      const saved = await saveImageToVaultAssetsCollisionSafe(deps, titleToUse, cleanSrc);
      if (!saved.success || !saved.createdNew) {
        throw new Error(saved.error || 'Could not save the image to the active Vault.');
      }
      return saved.relativePath;
    } catch (err) {
      console.warn('Failed to save image to Assets/ folder, falling back to original URL:', err);
      return cleanSrc;
    }
  };

  const sessionErrorMessage = (err: any, fallback: string): string =>
    err?.name === 'VaultSessionSupersededError'
      ? 'The Vault changed before this operation completed. The recipe was not added to the new Vault. Any image already written remains in the original Vault.'
      : err?.message || fallback;

  const handleReset = () => {
    importRequestRef.current += 1;
    importInFlightRef.current = false;
    setGrabbedData(null);
    setPreviewTab('visual');
    setUrlInput('');
    setTextInput('');
    setEditTitle('');
    setEditCuisine('');
    setEditCategory('');
    setEditServings(undefined);
    setEditPrepTime('');
    setEditCookTime('');
    setEditDifficulty('Medium');
    setEditImage('');
    setSaveImageToAssets(true);
    setLoadingStep('');
    setErrorMsg(null);
    setErrorCode(null);
    setWafBlockedUrl(null);
    setSelectedChoices({});
    setIsExtracting(false);
  };

  const handleSaveToVault = async () => {
    if (operationLockRef.current || importInFlightRef.current || !grabbedData) return;
    if (isIncomplete) {
      setErrorMsg(
        'This recipe is incomplete. Complete the missing details in the Editor or paste the full recipe before saving.',
      );
      return;
    }
    if (!choicesResolved) {
      setErrorMsg('Choose one option for each ingredient alternative before saving.');
      return;
    }
    operationLockRef.current = 'save';
    setIsSaving(true);
    setErrorMsg(null);
    try {
      const cleanTitle = editTitle.trim() || 'Untitled Recipe';
      const execute = async (deps: SaveImageDeps) => {
        const finalImage = await processImageSave(cleanTitle, editImage, deps);
        const finalRecipe = constructFinalRecipe(finalImage);
        const validation = await validateRecipeAssetReferences(deps, finalRecipe);
        if (!validation.ok) {
          throw new Error(
            validation.reason || 'The active Vault could not verify this recipe image reference.',
          );
        }
        await onSaveRecipe(finalRecipe);
      };
      const needsVaultAssetDeps =
        imageRequiresAssetWrite(editImage, saveImageToAssets) ||
        markdownHasVaultLocalReference(markdownPreview);
      if (needsVaultAssetDeps && runSessionAsset) {
        await runSessionAsset(execute);
      } else {
        await execute(imageService ?? { folderHandle });
      }
      if (!mountedRef.current) return;
      handleReset();
      onClose();
    } catch (err: any) {
      if (mountedRef.current) {
        setErrorMsg(sessionErrorMessage(err, 'Failed to save recipe to vault.'));
      }
    } finally {
      operationLockRef.current = null;
      if (mountedRef.current) {
        setLoadingStep('');
        setIsSaving(false);
      }
    }
  };

  const handleOpenEditor = async () => {
    if (operationLockRef.current || importInFlightRef.current || !grabbedData) return;
    if (!choicesResolved) {
      setErrorMsg('Choose one option for each ingredient alternative before continuing.');
      return;
    }
    operationLockRef.current = 'editor';
    setIsOpeningEditor(true);
    setErrorMsg(null);
    try {
      const cleanTitle = editTitle.trim() || 'Untitled Recipe';
      const needsAssetWrite = imageRequiresAssetWrite(editImage, saveImageToAssets);
      let finalRecipe: ObsidianRecipe;
      if (needsAssetWrite) {
        const execute = async (deps: SaveImageDeps) => {
          const finalImage = await processImageSave(cleanTitle, editImage, deps);
          return constructFinalRecipe(finalImage);
        };
        finalRecipe = runSessionAsset
          ? await runSessionAsset(execute)
          : await execute(imageService ?? { folderHandle });
      } else {
        finalRecipe = constructFinalRecipe(editImage);
      }
      if (!mountedRef.current) return;
      onOpenInEditor?.(finalRecipe);
      handleReset();
      onClose();
    } catch (err: any) {
      if (mountedRef.current) {
        setErrorMsg(sessionErrorMessage(err, 'Failed to open recipe in editor.'));
      }
    } finally {
      operationLockRef.current = null;
      if (mountedRef.current) {
        setLoadingStep('');
        setIsOpeningEditor(false);
      }
    }
  };

  const handlePreviewTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    current: 'visual' | 'markdown',
  ) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = current === 'visual' ? 'markdown' : 'visual';
    setPreviewTab(next);
    const nextButton = document.getElementById(`rg-preview-${next}-tab`);
    nextButton?.focus();
  };

  const handleModeTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    current: 'url' | 'text',
  ) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = current === 'url' ? 'text' : 'url';
    setInputMode(next);
    const nextButton = document.getElementById(`rg-source-${next}-tab`);
    nextButton?.focus();
  };

  const showPhoto =
    Boolean(previewImageRef) &&
    !imageLoadFailed &&
    Boolean(safePreviewImageUrl);

  return (
    <div
      ref={workspaceRef}
      id="recipe-grabber-workspace"
      data-testid="recipe-grabber-workspace"
      data-stage={stage}
      className="kc-rg-workspace mx-auto w-full max-w-7xl"
    >
      {/* Editorial workspace introduction */}
      <header className="kc-rg-hero">
        <div className="kc-rg-hero-copy">
          <p className="kc-rg-eyebrow">The Kitchen Codex · Signature Edition</p>
          <h1 className="kc-rg-title font-serif">Recipe Grabber</h1>
          <p className="kc-rg-deck">
            {stage === 'import'
              ? 'Bring a recipe from the web into your Vault. Paste a link or the recipe text, review what arrived, and save only when it looks right.'
              : 'Your imported recipe is ready to inspect. Refine its note details, preview the finished page, then save it to your Vault when you choose.'}
          </p>
        </div>
        <div className="kc-rg-hero-actions">
          <div className="kc-rg-safety-note" role="note">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <strong>Nothing is saved automatically.</strong> Other apps or sites can&apos;t write to
              your Vault through this workspace until you review the recipe and choose Save.
            </span>
          </div>
          <button
            id="rg-back-btn"
            type="button"
            onClick={onClose}
            className="kc-rg-back-btn"
            title="Leave the Recipe Grabber and return to the previous view"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Vault</span>
          </button>
        </div>
      </header>

      {/* Clear two-stage flow */}
      <ol className="kc-rg-steps" aria-label="Recipe import stages">
        <li
          className="kc-rg-step"
          data-state={stage === 'review' ? 'complete' : 'current'}
          aria-current={stage === 'import' ? 'step' : undefined}
        >
          <span className="kc-rg-step-index" aria-hidden="true">
            {stage === 'review' ? <Check className="h-4 w-4" /> : '01'}
          </span>
          <span className="kc-rg-step-copy">
            <span className="kc-rg-step-label font-serif">Import source</span>
            <span className="kc-rg-step-sub">Website URL, recipe text, or HTML</span>
          </span>
          {stage === 'review' && (
            <span className="kc-rg-step-state">Imported</span>
          )}
        </li>
        <li
          className="kc-rg-step"
          data-state={stage === 'review' ? 'current' : 'upcoming'}
          aria-current={stage === 'review' ? 'step' : undefined}
        >
          <span className="kc-rg-step-index" aria-hidden="true">02</span>
          <span className="kc-rg-step-copy">
            <span className="kc-rg-step-label font-serif">Review &amp; save</span>
            <span className="kc-rg-step-sub">Inspect the recipe, refine details, save to Vault</span>
          </span>
        </li>
      </ol>

      {stage === 'import' ? (
        <div className="kc-rg-import-grid">
          <section
            className="kc-rg-panel kc-rg-source-panel"
            aria-labelledby="rg-source-heading"
          >
            <div className="kc-rg-panel-head">
              <div>
                <p className="kc-rg-panel-eyebrow">Step 01 · Import source</p>
                <h2 id="rg-source-heading" className="kc-rg-panel-title font-serif">
                  Where is the recipe?
                </h2>
                <p className="kc-rg-panel-sub">
                  Choose a website link or paste the recipe exactly as you have it. Importing extracts
                  the recipe into a review draft first.
                </p>
              </div>
            </div>

            <div
              className="kc-rg-mode-tabs"
              role="tablist"
              aria-label="Import source type"
            >
              <button
                id="rg-source-url-tab"
                type="button"
                role="tab"
                aria-selected={inputMode === 'url'}
                aria-controls="rg-import-url-panel"
                tabIndex={inputMode === 'url' ? 0 : -1}
                onClick={() => {
                  setInputMode('url');
                  setErrorMsg(null);
                }}
                onKeyDown={(event) => handleModeTabKeyDown(event, 'url')}
                disabled={busy}
                className="kc-rg-mode-tab"
              >
                <LinkIcon className="h-4 w-4" aria-hidden="true" />
                <span>Website URL</span>
              </button>
              <button
                id="rg-source-text-tab"
                type="button"
                role="tab"
                aria-selected={inputMode === 'text'}
                aria-controls="rg-import-text-panel"
                tabIndex={inputMode === 'text' ? 0 : -1}
                onClick={() => {
                  setInputMode('text');
                  setErrorMsg(null);
                }}
                onKeyDown={(event) => handleModeTabKeyDown(event, 'text')}
                disabled={busy}
                className="kc-rg-mode-tab"
              >
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span>Paste Recipe Text / HTML</span>
              </button>
            </div>

            {inputMode === 'url' ? (
              <form
                id="rg-import-url-panel"
                role="tabpanel"
                aria-labelledby="rg-source-url-tab"
                onSubmit={handleGrabRecipe}
                className="kc-rg-import-form"
              >
                <div className="kc-rg-field">
                  <label htmlFor="recipe-url-input" className="kc-rg-label">
                    Recipe Webpage Link
                  </label>
                  <div className="kc-rg-input-icon-wrap">
                    <LinkIcon className="kc-rg-input-icon h-4 w-4" aria-hidden="true" />
                    <input
                      id="recipe-url-input"
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://www.seriouseats.com/... or https://cooking.nytimes.com/..."
                      disabled={busy}
                      autoComplete="url"
                      className="kc-rg-input kc-rg-input--with-icon"
                    />
                  </div>
                  <p className="kc-rg-field-hint">
                    Paste the full http(s) link to a recipe page. TKC fetches the page securely and
                    extracts the recipe for you to review.
                  </p>
                </div>

                <button
                  id="grab-recipe-submit-btn"
                  type="submit"
                  disabled={busy || !urlInput.trim()}
                  className="kc-rg-primary-btn kc-rg-submit-btn"
                >
                  {isExtracting ? (
                    <>
                      <RefreshCw className="h-4 w-4 kc-rg-spin" aria-hidden="true" />
                      <span>Extracting recipe...</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>Grab &amp; Import Recipe</span>
                    </>
                  )}
                </button>
              </form>
            ) : (
              <form
                id="rg-import-text-panel"
                role="tabpanel"
                aria-labelledby="rg-source-text-tab"
                onSubmit={handleGrabRecipe}
                className="kc-rg-import-form"
              >
                <div className="kc-rg-field">
                  <label htmlFor="recipe-text-input" className="kc-rg-label">
                    Paste Raw Recipe Text or HTML
                  </label>
                  <textarea
                    id="recipe-text-input"
                    rows={10}
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    placeholder="Paste recipe ingredients, cooking steps, and notes here..."
                    disabled={busy}
                    className="kc-rg-textarea"
                  />
                  <p className="kc-rg-field-hint">
                    Plain text or copied page HTML is accepted. Nothing is saved until you review the
                    extracted recipe and choose Save.
                  </p>
                </div>

                <button
                  id="rg-paste-submit-btn"
                  type="submit"
                  disabled={busy || !textInput.trim()}
                  className="kc-rg-primary-btn kc-rg-submit-btn"
                >
                  {isExtracting ? (
                    <>
                      <RefreshCw className="h-4 w-4 kc-rg-spin" aria-hidden="true" />
                      <span>Extracting recipe...</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>Parse &amp; Import Recipe</span>
                    </>
                  )}
                </button>
              </form>
            )}

            {isExtracting && (
              <div className="kc-rg-progress" role="status" aria-live="polite">
                <span className="kc-rg-progress-spinner" aria-hidden="true" />
                <div>
                  <p className="kc-rg-progress-title">
                    {loadingStep || 'Extracting recipe data...'}
                  </p>
                  <p className="kc-rg-progress-copy">
                    Parsing recipe data, ingredients, cooking steps, and Recipe Markdown. Keep this
                    page open while it finishes.
                  </p>
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="kc-rg-alert kc-rg-alert--danger" role="alert">
                <div className="kc-rg-alert-main">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="kc-rg-alert-title">{errorAlertTitle}</p>
                    <p className="kc-rg-alert-copy">{errorMsg}</p>
                  </div>
                </div>
                <div className="kc-rg-alert-actions">
                  <button
                    type="button"
                    onClick={() => switchToPasteMode(false)}
                    className={
                      wafBlockedUrl
                        ? 'kc-rg-primary-btn kc-rg-alert-btn'
                        : 'kc-rg-secondary-btn kc-rg-alert-btn'
                    }
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Switch to Paste Recipe Text / HTML</span>
                  </button>
                  {wafBlockedUrl && safeWafUrl && (
                    <a
                      href={safeWafUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="kc-rg-secondary-btn kc-rg-alert-btn"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Open Site in New Tab</span>
                    </a>
                  )}
                </div>
                {!wafBlockedUrl && (
                  <p className="kc-rg-alert-tip">
                    Tip: If the website is blocked or behind a paywall, switch to the{' '}
                    <strong>Paste Recipe Text / HTML</strong> tab to import directly.
                  </p>
                )}
              </div>
            )}
          </section>

          <aside className="kc-rg-import-side" aria-label="Sample sources and import notes">
            <section className="kc-rg-panel kc-rg-samples-panel" aria-labelledby="rg-samples-heading">
              <p className="kc-rg-panel-eyebrow">Try the importer</p>
              <h2 id="rg-samples-heading" className="kc-rg-panel-title font-serif">
                Sample recipe links
              </h2>
              <p className="kc-rg-panel-sub">
                Choose a popular recipe page to fill the URL field, then start the import when you
                are ready.
              </p>
              <div className="kc-rg-sample-list">
                {SAMPLE_RECIPES.map((sample) => (
                  <button
                    key={sample.label}
                    type="button"
                    onClick={() => handleApplySample(sample.url)}
                    disabled={busy}
                    className="kc-rg-sample-btn"
                    title={sample.url}
                    aria-label={`Use sample recipe: ${sample.label}`}
                  >
                    <span className="kc-rg-sample-icon" aria-hidden="true">{sample.icon}</span>
                    <span className="kc-rg-sample-copy">
                      <span className="kc-rg-sample-label">{sample.label}</span>
                      <span className="kc-rg-sample-domain">
                        {hostnameOf(sample.url) || sample.url}
                      </span>
                    </span>
                    <ChevronRight className="kc-rg-sample-arrow h-4 w-4 shrink-0" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>

            <section className="kc-rg-panel kc-rg-import-notes" aria-labelledby="rg-next-heading">
              <p className="kc-rg-panel-eyebrow">How import works</p>
              <h2 id="rg-next-heading" className="kc-rg-panel-title font-serif">
                Extract first. Save later.
              </h2>
              <ol className="kc-rg-next-steps">
                <li>
                  <span className="kc-rg-next-index">1</span>
                  <span>
                    <strong>Extract</strong> the recipe from a website link, or paste the recipe text
                    or HTML.
                  </span>
                </li>
                <li>
                  <span className="kc-rg-next-index">2</span>
                  <span>
                    <strong>Review</strong> every ingredient, step, image, and note detail in a
                    full-page recipe preview.
                  </span>
                </li>
                <li>
                  <span className="kc-rg-next-index">3</span>
                  <span>
                    <strong>Save explicitly</strong> as Recipe Markdown, or open the draft in the
                    Editor first.
                  </span>
                </li>
              </ol>
              <div className="kc-rg-inline-note">
                <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Imported recipes keep their source attribution and are never written to your Vault
                  without your Save action.
                </span>
              </div>
            </section>
          </aside>
        </div>
      ) : (
        grabbedData && (
          <>
            {errorMsg && (
              <div className="kc-rg-alert kc-rg-alert--danger kc-rg-review-alert" role="alert">
                <div className="kc-rg-alert-main">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="kc-rg-alert-title">Recipe not saved</p>
                    <p className="kc-rg-alert-copy">{errorMsg}</p>
                  </div>
                </div>
              </div>
            )}

            {isIncomplete && (
              <div
                className="kc-rg-alert kc-rg-alert--warning kc-rg-review-alert"
                role="status"
                data-testid="rg-incomplete-review"
              >
                <div className="kc-rg-alert-main">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="kc-rg-alert-title">This recipe needs review before saving</p>
                    <p className="kc-rg-alert-copy">
                      Some recipe details are missing or incomplete. TKC kept what it recovered, but
                      direct Save stays off until the missing details are added.
                    </p>
                    {(grabbedData.extractionIssues?.length ?? 0) > 0 && (
                      <ul className="kc-rg-issue-list">
                        {grabbedData.extractionIssues!.map((issue, index) => (
                          <li key={index}>{issue}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
                <div className="kc-rg-alert-actions">
                  {onOpenInEditor && (
                    <button
                      type="button"
                      onClick={handleOpenEditor}
                      disabled={busy || !choicesResolved}
                      className="kc-rg-primary-btn kc-rg-alert-btn"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Edit Missing Details</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => switchToPasteMode(true)}
                    disabled={busy}
                    className="kc-rg-secondary-btn kc-rg-alert-btn"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Paste Recipe Text / HTML Instead</span>
                  </button>
                </div>
              </div>
            )}

            <div className="kc-rg-review-layout">
              <div className="kc-rg-preview-column">
                <div className="kc-rg-preview-toolbar">
                  <div
                    className="kc-rg-preview-tabs"
                    role="tablist"
                    aria-label="Recipe preview mode"
                  >
                    <button
                      id="rg-preview-visual-tab"
                      type="button"
                      role="tab"
                      aria-selected={previewTab === 'visual'}
                      aria-controls="rg-preview-panel"
                      tabIndex={previewTab === 'visual' ? 0 : -1}
                      onClick={() => setPreviewTab('visual')}
                      onKeyDown={(event) => handlePreviewTabKeyDown(event, 'visual')}
                      className="kc-rg-preview-tab"
                    >
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Visual Recipe Note</span>
                    </button>
                    <button
                      id="rg-preview-markdown-tab"
                      type="button"
                      role="tab"
                      aria-selected={previewTab === 'markdown'}
                      aria-controls="rg-preview-panel"
                      tabIndex={previewTab === 'markdown' ? 0 : -1}
                      onClick={() => setPreviewTab('markdown')}
                      onKeyDown={(event) => handlePreviewTabKeyDown(event, 'markdown')}
                      className="kc-rg-preview-tab"
                    >
                      <FileCode className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Recipe Markdown (.md)</span>
                    </button>
                  </div>
                  <span className="kc-rg-preview-meta">
                    {resolvedIngredients.length} ingredients · {grabbedData.instructions.length}{' '}
                    {grabbedData.instructions.length === 1 ? 'step' : 'steps'}
                  </span>
                </div>

                {previewTab === 'visual' ? (
                  <article
                    id="rg-preview-panel"
                    role="tabpanel"
                    aria-labelledby="rg-preview-visual-tab"
                    className="kc-rg-recipe-paper"
                  >
                    <div className="kc-rg-recipe-photo">
                      {showPhoto ? (
                        <img
                          src={safePreviewImageUrl ?? undefined}
                          alt={`${displayTitle} recipe photograph`}
                          referrerPolicy="no-referrer"
                          onError={() => setImageLoadFailed(true)}
                        />
                      ) : (
                        <div className="kc-rg-photo-empty">
                          <ImageIcon className="h-6 w-6" aria-hidden="true" />
                          <p className="font-serif">
                            {previewImageRef ? 'Photograph unavailable' : 'No photograph was included'}
                          </p>
                          <span>
                            {previewImageRef
                              ? 'Check the image reference in Recipe details, or leave it blank to save without a photograph.'
                              : 'Add an image URL or Vault Assets/ path in Recipe details if you have one.'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="kc-rg-recipe-content">
                      <header className="kc-rg-recipe-head">
                        <p className="kc-rg-recipe-kicker">
                          <span>{displayCuisine}</span>
                          <span aria-hidden="true">·</span>
                          <span>{displayCategory}</span>
                          <span aria-hidden="true">·</span>
                          <span>{editDifficulty}</span>
                        </p>
                        <h2 className="kc-rg-recipe-title font-serif">{displayTitle}</h2>
                        {grabbedData.description.trim() && (
                          <p className="kc-rg-recipe-desc">{grabbedData.description.trim()}</p>
                        )}
                        <div className="kc-rg-source-row">
                          <span>
                            <span className="kc-rg-source-label">Source</span>{' '}
                            <strong>{sourceLabel}</strong>
                          </span>
                          {sourceHref && (
                            <a
                              href={sourceHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="kc-rg-source-link"
                            >
                              <span>View original source</span>
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      </header>

                      <dl className="kc-rg-facts">
                        <div className="kc-rg-fact">
                          <dt>
                            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Prep time</span>
                          </dt>
                          <dd>{editPrepTime.trim() || '—'}</dd>
                        </div>
                        <div className="kc-rg-fact">
                          <dt>
                            <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Cook time</span>
                          </dt>
                          <dd>{editCookTime.trim() || '—'}</dd>
                        </div>
                        <div className="kc-rg-fact">
                          <dt>
                            <Hourglass className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Total time</span>
                          </dt>
                          <dd>{grabbedData.totalTime.trim() || '—'}</dd>
                        </div>
                        <div className="kc-rg-fact">
                          <dt>
                            <Users className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Servings</span>
                          </dt>
                          <dd>{displayServings}</dd>
                        </div>
                      </dl>

                      {ingredientChoices.length > 0 && (
                        <section
                          className="kc-rg-choice-section"
                          aria-labelledby="rg-choices-heading"
                        >
                          <h3
                            id="rg-choices-heading"
                            className="kc-rg-recipe-section-title font-serif"
                          >
                            Choose an ingredient option
                          </h3>
                          <p className="kc-rg-choice-intro">
                            This source lists alternative ingredients. Pick one option so only that
                            combination is included in the saved recipe, shopping list, and
                            nutrition.
                          </p>
                          {ingredientChoices.map((choice, choiceIndex) => (
                            <fieldset
                              key={`${choice.label}-${choiceIndex}`}
                              className="kc-rg-choice-group"
                              data-testid={`rg-choice-group-${choiceIndex}`}
                            >
                              <legend>{choice.label}</legend>
                              <div className="kc-rg-choice-options">
                                {choice.options.map((option, optionIndex) => (
                                  <label
                                    key={`${option.label}-${optionIndex}`}
                                    className="kc-rg-choice-option"
                                    data-selected={
                                      selectedChoices[choiceIndex] === optionIndex ? 'true' : 'false'
                                    }
                                  >
                                    <input
                                      type="radio"
                                      name={`rg-choice-${choiceIndex}`}
                                      value={optionIndex}
                                      checked={selectedChoices[choiceIndex] === optionIndex}
                                      onChange={() =>
                                        setSelectedChoices((previous) => ({
                                          ...previous,
                                          [choiceIndex]: optionIndex,
                                        }))
                                      }
                                      disabled={busy}
                                    />
                                    <span className="kc-rg-choice-copy">
                                      <strong>{option.label}</strong>
                                      <span>
                                        {option.ingredients
                                          .map((ingredient) =>
                                            stripWikilinkMarkup(
                                              ingredient.original || ingredient.name,
                                            ),
                                          )
                                          .join(' · ')}
                                      </span>
                                    </span>
                                  </label>
                                ))}
                              </div>
                            </fieldset>
                          ))}
                          {!choicesResolved && (
                            <p className="kc-rg-choice-required">
                              Choose one option to unlock Save and Open in Editor.
                            </p>
                          )}
                        </section>
                      )}

                      <div className="kc-rg-recipe-grid">
                        <section className="kc-rg-recipe-section" aria-labelledby="rg-ingredients-heading">
                          <h3 id="rg-ingredients-heading" className="kc-rg-recipe-section-title font-serif">
                            Ingredients
                          </h3>
                          {resolvedIngredients.length > 0 ? (
                            <ul className="kc-rg-ingredients">
                              {resolvedIngredients.map((ing, index) => (
                                <li key={index}>
                                  <span className="kc-rg-ingredient-dot" aria-hidden="true" />
                                  <span>{stripWikilinkMarkup(ing.original || ing.name)}</span>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="kc-rg-empty-note">No ingredients were extracted.</p>
                          )}
                        </section>

                        <section className="kc-rg-recipe-section" aria-labelledby="rg-method-heading">
                          <h3 id="rg-method-heading" className="kc-rg-recipe-section-title font-serif">
                            Method
                          </h3>
                          {grabbedData.instructions.length > 0 ? (
                            <ol className="kc-rg-method">
                              {grabbedData.instructions.map((instruction, index) => (
                                <li key={index}>
                                  <span className="kc-rg-step-number" aria-hidden="true">
                                    {instruction.stepNumber || index + 1}
                                  </span>
                                  <p>{instruction.text}</p>
                                </li>
                              ))}
                            </ol>
                          ) : (
                            <p className="kc-rg-empty-note">No cooking steps were extracted.</p>
                          )}
                        </section>
                      </div>

                      {grabbedData.callouts.length > 0 && (
                        <section className="kc-rg-callouts" aria-label="Recipe tips and callouts">
                          {grabbedData.callouts.map((callout, index) => (
                            <div
                              key={index}
                              className="kc-rg-callout"
                              data-callout={callout.type}
                            >
                              <Utensils className="h-4 w-4 shrink-0" aria-hidden="true" />
                              <div>
                                <p className="kc-rg-callout-title">
                                  {callout.title || callout.type || "Chef's note"}
                                </p>
                                <p className="kc-rg-callout-copy">{callout.content}</p>
                              </div>
                            </div>
                          ))}
                        </section>
                      )}

                      {grabbedData.notes?.trim() && (
                        <section className="kc-rg-recipe-notes" aria-labelledby="rg-notes-heading">
                          <h3 id="rg-notes-heading" className="kc-rg-recipe-section-title font-serif">
                            Cook&apos;s notes
                          </h3>
                          <p>{grabbedData.notes.trim()}</p>
                        </section>
                      )}
                    </div>
                  </article>
                ) : (
                  <section
                    id="rg-preview-panel"
                    role="tabpanel"
                    aria-labelledby="rg-preview-markdown-tab"
                    className="kc-rg-markdown-panel"
                  >
                    <div className="kc-rg-markdown-head">
                      <div>
                        <p className="kc-rg-panel-eyebrow">Recipe Markdown</p>
                        <h2 className="kc-rg-markdown-title font-serif">
                          {displayTitle}.md
                        </h2>
                      </div>
                      <span className="kc-rg-markdown-note">
                        This exact note will be saved to your Vault.
                      </span>
                    </div>
                    <pre className="kc-rg-markdown-code" data-testid="rg-markdown-preview">
                      {markdownPreview}
                    </pre>
                  </section>
                )}
              </div>

              <aside className="kc-rg-edit-column" aria-label="Recipe details and save actions">
                <section
                  className="kc-rg-panel kc-rg-action-panel"
                  aria-labelledby="rg-actions-heading"
                >
                  <p className="kc-rg-panel-eyebrow">Step 02 · Review &amp; save</p>
                  <h2 id="rg-actions-heading" className="kc-rg-panel-title font-serif">
                    Ready when you are
                  </h2>
                  <p className="kc-rg-panel-sub">
                    Nothing has been written to your Vault yet. Save the recipe as a note, or open
                    this draft in the Editor to keep working on it.
                  </p>
                  <div className="kc-rg-action-stack">
                    <button
                      id="save-grabbed-recipe-btn"
                      type="button"
                      onClick={handleSaveToVault}
                      disabled={busy || isIncomplete || !choicesResolved}
                      className="kc-rg-primary-btn kc-rg-action-primary"
                    >
                      {isSaving ? (
                        <RefreshCw className="h-4 w-4 kc-rg-spin" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      )}
                      <span>{isSaving ? 'Saving note...' : 'Save Note to Vault'}</span>
                    </button>
                    {(isIncomplete || !choicesResolved) && (
                      <p className="kc-rg-action-blocked-note" role="note">
                        {isIncomplete
                          ? 'This import is incomplete. Complete the recipe in the Editor or paste the full recipe before saving.'
                          : 'Choose one ingredient option before saving or opening this draft in the Editor.'}
                      </p>
                    )}
                    {onOpenInEditor && (
                      <button
                        id="rg-open-editor-btn"
                        type="button"
                        onClick={handleOpenEditor}
                        disabled={busy || !choicesResolved}
                        className="kc-rg-secondary-btn kc-rg-action-secondary"
                      >
                        {isOpeningEditor ? (
                          <RefreshCw className="h-4 w-4 kc-rg-spin" aria-hidden="true" />
                        ) : (
                          <Edit3 className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>
                          {isOpeningEditor
                            ? 'Opening editor...'
                            : isIncomplete
                              ? 'Complete in Editor'
                              : 'Open in Editor'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleReset}
                      disabled={busy}
                      className="kc-rg-quiet-btn kc-rg-action-quiet"
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      <span>Grab another</span>
                    </button>
                  </div>
                </section>

                <section
                  className="kc-rg-panel kc-rg-details-panel"
                  aria-labelledby="rg-details-heading"
                >
                  <p className="kc-rg-panel-eyebrow">Fine-tune the note</p>
                  <h2 id="rg-details-heading" className="kc-rg-panel-title font-serif">
                    Recipe details
                  </h2>
                  <p className="kc-rg-panel-sub">
                    Changes update the recipe preview and the Recipe Markdown that will be saved.
                  </p>

                  <div className="kc-rg-field-grid">
                    <div className="kc-rg-field kc-rg-field--full">
                      <label htmlFor="rg-title-input" className="kc-rg-label">
                        Recipe Title
                      </label>
                      <input
                        id="rg-title-input"
                        type="text"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        disabled={busy}
                        className="kc-rg-input"
                      />
                    </div>

                    <div className="kc-rg-field">
                      <label htmlFor="rg-cuisine-input" className="kc-rg-label">
                        Cuisine
                      </label>
                      <input
                        id="rg-cuisine-input"
                        type="text"
                        value={editCuisine}
                        onChange={(e) => setEditCuisine(e.target.value)}
                        disabled={busy}
                        className="kc-rg-input"
                      />
                    </div>

                    <div className="kc-rg-field">
                      <label htmlFor="rg-category-input" className="kc-rg-label">
                        Category
                      </label>
                      <input
                        id="rg-category-input"
                        type="text"
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value)}
                        disabled={busy}
                        className="kc-rg-input"
                      />
                    </div>

                    <div className="kc-rg-field">
                      <label htmlFor="rg-servings-input" className="kc-rg-label">
                        Servings
                      </label>
                      <input
                        id="rg-servings-input"
                        type="number"
                        min={1}
                        value={editServings ?? ''}
                        onChange={(e) => {
                          const n = parseInt(e.target.value, 10);
                          setEditServings(Number.isNaN(n) || n < 1 ? undefined : n);
                        }}
                        disabled={busy}
                        className="kc-rg-input"
                      />
                    </div>

                    <div className="kc-rg-field">
                      <label htmlFor="rg-difficulty-select" className="kc-rg-label">
                        Difficulty
                      </label>
                      <select
                        id="rg-difficulty-select"
                        value={editDifficulty}
                        onChange={(e) =>
                          setEditDifficulty(normalizeDifficulty(e.target.value))
                        }
                        disabled={busy}
                        className="kc-rg-select"
                      >
                        <option value="Easy">Easy</option>
                        <option value="Medium">Medium</option>
                        <option value="Hard">Hard</option>
                      </select>
                    </div>

                    <div className="kc-rg-field">
                      <label htmlFor="rg-prep-time-input" className="kc-rg-label">
                        Prep Time
                      </label>
                      <input
                        id="rg-prep-time-input"
                        type="text"
                        value={editPrepTime}
                        onChange={(e) => setEditPrepTime(e.target.value)}
                        placeholder="15 mins"
                        disabled={busy}
                        className="kc-rg-input"
                      />
                    </div>

                    <div className="kc-rg-field">
                      <label htmlFor="rg-cook-time-input" className="kc-rg-label">
                        Cook Time
                      </label>
                      <input
                        id="rg-cook-time-input"
                        type="text"
                        value={editCookTime}
                        onChange={(e) => setEditCookTime(e.target.value)}
                        placeholder="30 mins"
                        disabled={busy}
                        className="kc-rg-input"
                      />
                    </div>
                  </div>
                </section>

                <section
                  className="kc-rg-panel kc-rg-image-panel"
                  aria-labelledby="rg-image-heading"
                >
                  <p className="kc-rg-panel-eyebrow">Photography</p>
                  <h2 id="rg-image-heading" className="kc-rg-panel-title font-serif">
                    Recipe image
                  </h2>
                  <p className="kc-rg-panel-sub">
                    Keep the imported image reference, replace it, or leave it blank. Remote images
                    can be downloaded into the Vault&apos;s Assets/ folder when you save.
                  </p>

                  <div className="kc-rg-field">
                    <label htmlFor="rg-image-input" className="kc-rg-label">
                      Image URL or Vault asset reference
                    </label>
                    <input
                      id="rg-image-input"
                      type="text"
                      value={editImage}
                      onChange={(e) => setEditImage(e.target.value)}
                      placeholder="Image URL or Assets/filename.jpg"
                      disabled={busy}
                      className="kc-rg-input kc-rg-input--mono"
                    />
                  </div>

                  {previewImageRef && (
                    <label className="kc-rg-checkbox-row" htmlFor="rg-save-image-checkbox">
                      <input
                        id="rg-save-image-checkbox"
                        type="checkbox"
                        checked={saveImageToAssets}
                        onChange={(e) => setSaveImageToAssets(e.target.checked)}
                        disabled={busy}
                        className="kc-rg-checkbox"
                      />
                      <span className="kc-rg-checkbox-text">
                        <FolderDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          Download &amp; store image in vault <code>Assets/</code> folder
                        </span>
                      </span>
                    </label>
                  )}
                </section>
              </aside>
            </div>
          </>
        )
      )}
    </div>
  );
}

/**
 * Backwards-compatible modal entry point for legacy callers and direct tests.
 * Inside the App shell the real route is `RecipeGrabberWorkspace` rendered
 * directly inside <main>; this wrapper renders that same full workspace inline
 * when `isOpen` is true rather than a fixed overlay.
 */
export function RecipeGrabberModal({ isOpen, ...workspaceProps }: RecipeGrabberModalProps) {
  if (!isOpen) return null;
  return (
    <div id="recipe-grabber-modal" data-testid="recipe-grabber-modal">
      <RecipeGrabberWorkspace {...workspaceProps} />
    </div>
  );
}
