import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  BrainCircuit,
  X,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  FileQuestion,
  Layers,
  ArrowRight,
  RefreshCw,
  Check,
  ShieldCheck,
  Zap,
  Info,
  Sliders,
  Clock,
  Flame,
  Users,
  Tag,
  ChefHat,
  ChevronRight,
  BookOpen,
  Filter,
  CheckSquare,
  Square,
  Search,
  Image,
  ImageOff,
  ArrowLeft,
  ExternalLink,
} from 'lucide-react';
import {
  ObsidianRecipe,
  MetadataHealthReport,
  VaultHealthSummary,
  RecoveredRecipeMetadata,
  MetadataHealthStatus,
  RecoveryConfidence,
} from '../types';
import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from '../application/aiSelection';
import {
  assessRecipeHealth,
  summarizeVaultHealth,
  mergeRecoveredMetadata,
  normalizeTimeString,
  defaultAcceptedRecoveredFields,
  selectBatchAcceptedRecoveredFields,
} from '../utils/vaultIntelligence';
import {
  assessRecipeImageHealth,
  type RecipeImageHealth,
} from '../core/recipeImage';
import {
  RecipeImageRecoveryController,
  fetchGeneratedPreviewBytes,
  isImageRecoverySupported,
  type RecipeImageRecoverySupport,
  type RecipeImageRecoveryState,
} from '../application/recipeImageRecovery';
import { createTemporaryPreviewUrl, releaseTemporaryPreviewUrl } from '../utils/assetProvenance';
import {
  createShisoVaultCapability,
  type ShisoVaultCapability,
  type ShisoVaultInvestigationResult,
} from '../application/shisoVaultCapabilities';
import { recipeIdentity } from '../utils/recipeRelationships';
import { formatSimilarityPercent } from './RecipeRelationshipsPanel';
import {
  IMAGE_HEALTH_CATEGORIES,
  VAULT_INTELLIGENCE_SECTIONS,
  buildVaultIntelligenceOverview,
  imageHealthCategory,
  imageHealthCategoryDescription,
  imageHealthCategoryLabel,
  imageHealthDetailLabel,
  metadataFieldLabel,
  type ImageHealthCategory,
  type VaultIntelligenceSection,
} from '../utils/vaultIntelligenceWorkspace';

interface VaultIntelligenceModalProps {
  isOpen: boolean;
  onClose: () => void;
  recipes: ObsidianRecipe[];
  onSaveRecipe: (updated: ObsidianRecipe) => Promise<void> | void;
  onBatchSaveRecipes?: (updatedList: ObsidianRecipe[]) => Promise<void> | void;
  initialSelectedRecipeId?: string | null;
  /** Optional workspace section to open (recipe-specific entry opens Recovery). */
  initialSection?: VaultIntelligenceSection;
  network: NetworkAdapter;
  /**
   * Vault Intelligence Image Recovery (v0.7 2B): shell-provided support object.
   * PRESENT only when every capability is real (writable vault + AssetAdapter +
   * generation wiring + vault session id). Never fake support.
   */
  imageRecovery?: RecipeImageRecoverySupport;
  /** Truthful reason shown when image recovery is unavailable on this surface. */
  imageRecoveryUnavailableReason?: string;
  /** In-memory canonical update after a successful image save (no re-write). */
  onRecipeImageSaved?: (recipeId: string, imagePath: string) => void;
  /** Live application-owned CKI-01 read-only Vault investigation capability. */
  vaultCapabilities?: ShisoVaultCapability;
  /** Explicit owner action to open a related recipe in the normal recipe view. */
  onOpenRecipe?: (recipeId: string) => void;
}

export interface RecipeImageFindingViewProps {
  /** Live image-health finding (null = still checking). */
  health: RecipeImageHealth | null;
  /** True only when every image-recovery capability is present on this surface. */
  canGenerate: boolean;
  /** Truthful unavailability reason (shown instead of any Generate action). */
  unavailableReason?: string;
  /** Controller state (phases: idle/generating/preview/saving/saved). */
  recoveryState: RecipeImageRecoveryState;
  busy: boolean;
  onGenerate: () => void;
  /** Explicit per-generation confirmation for a paid/variable quote. */
  onConfirm?: () => void;
  onSave: () => void;
  onRegenerate: () => void;
  onCancel: () => void;
  /**
   * Managed object URL for the transient preview, resolved through the
   * authenticated `NetworkAdapter.getBytes` path (never a plain protected-route
   * `<img src>`, which cannot attach authorization). Null while loading or when
   * the adapter has no binary path (fail closed with a bounded placeholder).
   */
  previewUrl?: string | null;
}

/**
 * Per-recipe image-issue surface (presentational; exported for tests).
 * Uses `assessRecipeImageHealth` findings DIRECTLY — never `getRecipeImage()`.
 * Recovery actions are offered ONLY for `missing` / `broken_local`, and the
 * Generate action ONLY when the surface truly supports it. `valid_local` and
 * `remote_present` get NO recovery action (never replace a valid image);
 * `invalid_remote` / `unverifiable_local` are informational only.
 */
export function RecipeImageFindingView({
  health,
  canGenerate,
  unavailableReason,
  recoveryState,
  busy,
  onGenerate,
  onConfirm,
  onSave,
  onRegenerate,
  onCancel,
  previewUrl,
}: RecipeImageFindingViewProps) {
  const { phase, quote, preview, message, messageKind } = recoveryState;

  const finding = (() => {
    if (!health) {
      return (
        <div className="kc-vi-finding-note">
          <RefreshCw className="kc-vi-spin h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Checking image status...</span>
        </div>
      );
    }
    switch (health.kind) {
      case 'missing':
        return (
          <div className="kc-vi-finding-row">
            <div className="kc-vi-finding-main">
              <ImageOff className="kc-vi-finding-icon kc-vi-finding-icon--warning" aria-hidden="true" />
              <div className="min-w-0">
                <div className="kc-vi-finding-title kc-vi-finding-title--warning">No image</div>
                <p className="kc-vi-finding-desc">{health.reason}</p>
              </div>
            </div>
            {canGenerate ? (
              <button
                type="button"
                onClick={onGenerate}
                disabled={busy}
                data-testid="generate-image"
                className="kc-vi-primary-btn kc-vi-generate-btn"
              >
                <Sparkles className={`h-4 w-4 ${phase === 'generating' ? 'kc-vi-spin' : ''}`} aria-hidden="true" />
                <span>{phase === 'generating' ? 'Generating...' : 'Generate Image'}</span>
              </button>
            ) : (
              unavailableReason && (
                <span className="kc-vi-unavailable-reason">{unavailableReason}</span>
              )
            )}
          </div>
        );
      case 'broken_local':
        return (
          <div className="kc-vi-finding-row">
            <div className="kc-vi-finding-main">
              <ImageOff className="kc-vi-finding-icon kc-vi-finding-icon--danger" aria-hidden="true" />
              <div className="min-w-0">
                <div className="kc-vi-finding-title kc-vi-finding-title--danger">Broken local image</div>
                <p className="kc-vi-finding-desc">{health.reason}</p>
                <p className="kc-vi-finding-ref">{health.imageRef}</p>
                {canGenerate && (
                  <p className="kc-vi-finding-note">
                    A generated replacement can repair the image field. The old broken file is not deleted.
                  </p>
                )}
              </div>
            </div>
            {canGenerate ? (
              <button
                type="button"
                onClick={onGenerate}
                disabled={busy}
                data-testid="generate-image"
                className="kc-vi-primary-btn kc-vi-generate-btn"
              >
                <Sparkles className={`h-4 w-4 ${phase === 'generating' ? 'kc-vi-spin' : ''}`} aria-hidden="true" />
                <span>{phase === 'generating' ? 'Generating...' : 'Generate Image'}</span>
              </button>
            ) : (
              unavailableReason && (
                <span className="kc-vi-unavailable-reason">{unavailableReason}</span>
              )
            )}
          </div>
        );
      case 'invalid_remote':
        return (
          <div className="kc-vi-finding-row">
            <div className="kc-vi-finding-main">
              <AlertTriangle className="kc-vi-finding-icon kc-vi-finding-icon--warning" aria-hidden="true" />
              <div className="min-w-0">
                <div className="kc-vi-finding-title kc-vi-finding-title--warning">Invalid remote image reference</div>
                <p className="kc-vi-finding-desc">{health.reason}</p>
                <p className="kc-vi-finding-ref">{health.imageRef}</p>
              </div>
            </div>
          </div>
        );
      case 'unverifiable_local':
        return (
          <div className="kc-vi-finding-row">
            <div className="kc-vi-finding-main">
              <Info className="kc-vi-finding-icon kc-vi-finding-icon--info" aria-hidden="true" />
              <div className="min-w-0">
                <div className="kc-vi-finding-title kc-vi-finding-title--info">Local image could not be verified</div>
                <p className="kc-vi-finding-desc">{health.reason}</p>
              </div>
            </div>
          </div>
        );
      case 'valid_local':
      case 'remote_present':
      default:
        return (
          <div className="kc-vi-finding-row">
            <div className="kc-vi-finding-main">
              <CheckCircle2 className="kc-vi-finding-icon kc-vi-finding-icon--success" aria-hidden="true" />
              <div className="min-w-0">
                <div className="kc-vi-finding-title kc-vi-finding-title--success">Image looks healthy</div>
                <p className="kc-vi-finding-desc">{health.reason}</p>
              </div>
            </div>
          </div>
        );
    }
  })();

  return (
    <div className="kc-vi-image-finding" data-testid="recipe-image-section">
      <div className="kc-vi-image-finding-head">
        <Image className="h-4 w-4" aria-hidden="true" />
        <span className="kc-vi-image-finding-title">Recipe Image</span>
        <span className="kc-vi-image-finding-tag">Image Recovery</span>
      </div>

      {finding}

      {/* Message banner (bounded, user-facing only) */}
      {message && (
        <div
          className={`kc-vi-alert ${
            messageKind === 'success'
              ? 'kc-vi-alert--success'
              : messageKind === 'error'
                ? 'kc-vi-alert--danger'
                : 'kc-vi-alert--info'
          }`}
        >
          {messageKind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{message}</span>
        </div>
      )}

      {/* Paid/variable quote: provider, exact model, credential source, and the
          truthful pricing classification BEFORE the one confirmed generation. */}
      {phase === 'confirming' && quote && (
        <div data-testid="image-generation-quote" className="kc-vi-image-quote">
          <div className="kc-vi-image-quote-kicker">Confirm image generation</div>
          <div className="kc-vi-image-quote-provider">{quote.provider.name}</div>
          <div className="kc-vi-image-quote-model">{quote.model}</div>
          <div className="kc-vi-image-quote-credential">
            {quote.credentialSource === 'session_only' ? 'Using your temporary API key' : 'Using server API key'}
          </div>
          <div className="kc-vi-image-quote-cost">{quote.costLabel}</div>
          <div className="kc-vi-image-actions">
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="kc-vi-quiet-btn"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy || !onConfirm}
              data-testid="confirm-generate-image"
              className="kc-vi-primary-btn"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span>Confirm &amp; Generate</span>
            </button>
          </div>
        </div>
      )}

      {/* Preview: AI-generated, transient, nothing saved yet. Rendered from a
          managed object URL built from authenticated preview bytes — never a
          plain protected-route request and never a base64/data URL. */}
      {preview && (
        <div className="kc-vi-image-preview">
          <div className="kc-vi-image-preview-head">
            <span className="kc-vi-image-preview-kicker">AI-generated preview</span>
            <span className="kc-vi-image-preview-hint">nothing saved yet</span>
          </div>
          {previewUrl ? (
            <img
              src={previewUrl}
              alt="AI-generated recipe preview"
              data-testid="recipe-image-preview"
              className="kc-vi-preview-image"
            />
          ) : (
            <div
              data-testid="recipe-image-preview-loading"
              role="status"
              className="kc-vi-preview-loading"
            >
              Loading secure preview…
            </div>
          )}
          <div className="kc-vi-image-preview-meta">
            {preview.provider} · {preview.model}
          </div>
          <div className="kc-vi-image-actions">
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="kc-vi-quiet-btn"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onRegenerate}
              disabled={busy}
              data-testid="regenerate-image"
              className="kc-vi-secondary-btn"
            >
              <RefreshCw className={`h-4 w-4 ${phase === 'generating' ? 'kc-vi-spin' : ''}`} aria-hidden="true" />
              <span>{phase === 'generating' ? 'Generating...' : 'Regenerate'}</span>
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={busy}
              data-testid="save-image"
              className="kc-vi-primary-btn kc-vi-success-btn"
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              <span>{phase === 'saving' ? 'Saving...' : 'Save Image'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface VaultIntelligenceWorkspaceProps {
  onClose: () => void;
  recipes: ObsidianRecipe[];
  onSaveRecipe: (updated: ObsidianRecipe) => Promise<void> | void;
  onBatchSaveRecipes?: (updatedList: ObsidianRecipe[]) => Promise<void> | void;
  initialSelectedRecipeId?: string | null;
  initialSection?: VaultIntelligenceSection;
  network: NetworkAdapter;
  /**
   * Vault Intelligence Image Recovery (v0.7 2B): shell-provided support object.
   * PRESENT only when every capability is real (writable vault + AssetAdapter +
   * generation wiring + vault session id). Never fake support.
   */
  imageRecovery?: RecipeImageRecoverySupport;
  /** Truthful reason shown when image recovery is unavailable on this surface. */
  imageRecoveryUnavailableReason?: string;
  /** In-memory canonical update after a successful image save (no re-write). */
  onRecipeImageSaved?: (recipeId: string, imagePath: string) => void;
  /**
   * The live application-owned CKI-01 read-only Vault capability. Reusing it
   * directly keeps Vault-session identity, lifecycle checks and deterministic
   * relationship evidence identical to the conversational investigation path —
   * without any conversational AI round trip.
   */
  vaultCapabilities?: ShisoVaultCapability;
  /** Explicit owner action to open a related recipe in the normal recipe view. */
  onOpenRecipe?: (recipeId: string) => void;
}

const METADATA_STATUS_META: Readonly<
  Record<
    MetadataHealthStatus,
    { readonly label: string; readonly shortDescription: string; readonly badgeClass: string }
  >
> = {
  complete: {
    label: 'Complete',
    shortDescription: 'Core metadata is fully authored.',
    badgeClass: 'kc-vi-badge--success',
  },
  mostly_complete: {
    label: 'Mostly complete',
    shortDescription: 'A few optional metadata fields remain.',
    badgeClass: 'kc-vi-badge--info',
  },
  incomplete: {
    label: 'Incomplete',
    shortDescription: 'Key timings or yield still need review.',
    badgeClass: 'kc-vi-badge--warning',
  },
  legacy: {
    label: 'Legacy format',
    shortDescription: 'Older frontmatter lacks modern metadata.',
    badgeClass: 'kc-vi-badge--accent',
  },
};

const SECTION_TABS: ReadonlyArray<{
  id: VaultIntelligenceSection;
  index: string;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
}> = [
  {
    id: 'overview',
    index: '01',
    label: 'Overview',
    subtitle: 'Collection intelligence',
    icon: BrainCircuit,
  },
  {
    id: 'relationships',
    index: '02',
    label: 'Relationships',
    subtitle: 'Similar & shared',
    icon: Layers,
  },
  {
    id: 'recovery',
    index: '03',
    label: 'Recovery',
    subtitle: 'Review & Recovery Queue',
    icon: Sparkles,
  },
  {
    id: 'images',
    index: '04',
    label: 'Images',
    subtitle: 'Inventory & recovery',
    icon: Image,
  },
];

type RecoveryHealthFilter = 'all' | MetadataHealthStatus;
type ImageFilter = 'all' | ImageHealthCategory;

interface ImageInventoryEntry {
  readonly recipe: ObsidianRecipe;
  readonly health: RecipeImageHealth;
  readonly category: ImageHealthCategory;
}

interface ImageInventoryState {
  readonly loading: boolean;
  readonly entries: readonly ImageInventoryEntry[];
  readonly scanned: number;
  readonly total: number;
}

interface RecoveredMetadataEvidence {
  readonly recipeId: string;
  readonly vaultSession: string;
  readonly requestId: number;
  readonly data: RecoveredRecipeMetadata;
}

/** Stable identity of the live Vault session that owns a recovery response. */
function vaultSessionBindingOf(capability: ShisoVaultCapability): string {
  if (typeof capability?.getStatus !== 'function') return 'vault-session-unavailable';
  try {
    const status = capability.getStatus();
    return JSON.stringify([
      status.vault_id,
      status.source,
      status.lifecycle_id ?? '',
      status.connected ? 'connected' : 'disconnected',
    ]);
  } catch {
    return 'vault-session-unavailable';
  }
}

function describeInvestigationCoverage(
  result: ShisoVaultInvestigationResult | null,
): { readonly label: string; readonly detail: string; readonly complete: boolean } {
  if (!result) {
    return {
      label: 'Read-only analysis unavailable',
      detail: 'The Vault investigation authority is not available on this surface.',
      complete: false,
    };
  }
  if (result.termination === 'cancelled') {
    return {
      label: 'Investigation cancelled',
      detail: 'The read-only investigation was cancelled. No evidence was accepted.',
      complete: false,
    };
  }
  if (result.termination === 'changed_source') {
    return {
      label: 'Vault changed',
      detail: 'The active Vault changed during the investigation. The stale result was discarded.',
      complete: false,
    };
  }
  if (result.termination === 'read_failed') {
    return {
      label: 'Vault could not be read',
      detail: result.message ?? 'The active Vault could not be read. No evidence was returned.',
      complete: false,
    };
  }
  if (result.termination === 'source_not_found') {
    return {
      label: 'Source recipe not found',
      detail: result.message ?? 'The source recipe is not present in the active Vault.',
      complete: false,
    };
  }
  if (result.termination === 'invalid_request') {
    return {
      label: 'Investigation unavailable',
      detail: result.message ?? 'The read-only investigation request is invalid.',
      complete: false,
    };
  }
  if (result.coverage_complete) {
    return {
      label: 'Complete Vault scan',
      detail: `Reviewed ${result.scanned_recipes} of ${result.total_recipes} ${result.total_recipes === 1 ? 'recipe' : 'recipes'}.`,
      complete: true,
    };
  }
  return {
    label: 'Partial coverage',
    detail: `Scanned ${result.scanned_recipes} of ${result.total_recipes} recipes; results are not complete.${
      result.message ? ` ${result.message}` : ''
    }`,
    complete: false,
  };
}

function imageRefText(recipe: ObsidianRecipe): string {
  const ref = typeof recipe.image === 'string' ? recipe.image.trim() : '';
  return ref || 'No image reference assigned';
}

export function VaultIntelligenceWorkspace({
  onClose,
  recipes,
  onSaveRecipe,
  onBatchSaveRecipes: _onBatchSaveRecipes,
  initialSelectedRecipeId,
  initialSection,
  network,
  imageRecovery,
  imageRecoveryUnavailableReason,
  onRecipeImageSaved,
  vaultCapabilities,
  onOpenRecipe,
}: VaultIntelligenceWorkspaceProps) {
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const initialResolvedSection: VaultIntelligenceSection = initialSection
    ?? (initialSelectedRecipeId ? 'recovery' : 'overview');
  const [activeSection, setActiveSection] = useState<VaultIntelligenceSection>(initialResolvedSection);
  const [healthFilter, setHealthFilter] = useState<RecoveryHealthFilter>('all');
  const [missingFieldFilter, setMissingFieldFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(
    initialSelectedRecipeId ?? null,
  );
  const [relationshipSourceId, setRelationshipSourceId] = useState<string | null>(
    initialSelectedRecipeId ?? recipes[0]?.id ?? null,
  );
  const [imageFilter, setImageFilter] = useState<ImageFilter>('all');
  const [imageSearch, setImageSearch] = useState('');

  // Recovery state for currently selected recipe
  const [isRecovering, setIsRecovering] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [recoveredEvidence, setRecoveredEvidence] = useState<RecoveredMetadataEvidence | null>(null);
  const recoveryRequestIdRef = useRef(0);
  const selectedRecipeIdRef = useRef<string | null>(selectedRecipeId);
  const activeVaultCapabilityRef = useRef<ShisoVaultCapability | null>(null);
  const [acceptedFields, setAcceptedFields] = useState<Record<string, boolean>>({
    prepTime: true,
    cookTime: true,
    totalTime: true,
    servings: true,
    calories: true,
    nutrition: true,
    category: true,
    cuisine: true,
    difficulty: true,
    suggestedTags: true,
  });

  // Batch recovery state
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number; success: number }>({
    current: 0,
    total: 0,
    success: 0,
  });
  const [saveSuccessNotice, setSaveSuccessNotice] = useState<string | null>(null);

  // Entering the full-page workspace should always present its editorial
  // introduction at the top of the main scroll region.
  useEffect(() => {
    const root = workspaceRef.current;
    if (root && typeof root.scrollIntoView === 'function') {
      root.scrollIntoView({ block: 'start' });
    }
  }, []);

  // Derived overview data (metadata health, distributions, gaps, recovery status).
  const vaultHealth = useMemo(() => summarizeVaultHealth(recipes), [recipes]);
  const overview = useMemo(() => buildVaultIntelligenceOverview(recipes), [recipes]);
  const recipeRelationshipMap = useMemo(() => {
    const map = new Map<string, ObsidianRecipe>();
    for (const recipe of recipes) {
      const identity = recipeIdentity(recipe);
      if (identity) map.set(identity, recipe);
      if (recipe.id) map.set(recipe.id, recipe);
    }
    return map;
  }, [recipes]);

  // Navigate from an overview finding into the appropriate workspace section.
  const openRecovery = useCallback(
    (options: {
      readonly status?: RecoveryHealthFilter;
      readonly missingField?: string | null;
      readonly recipeId?: string | null;
    } = {}) => {
      if (options.status !== undefined) setHealthFilter(options.status);
      if (options.missingField !== undefined) setMissingFieldFilter(options.missingField);
      if (options.recipeId) setSelectedRecipeId(options.recipeId);
      setActiveSection('recovery');
    },
    [],
  );

  const switchSection = useCallback((section: VaultIntelligenceSection) => {
    setActiveSection(section);
    const root = workspaceRef.current;
    if (root && typeof root.scrollIntoView === 'function') {
      root.scrollIntoView({ block: 'start' });
    }
  }, []);

  const handleTabKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, section: VaultIntelligenceSection) => {
      const index = VAULT_INTELLIGENCE_SECTIONS.indexOf(section);
      let nextSection: VaultIntelligenceSection | null = null;
      if (event.key === 'ArrowRight') {
        nextSection = VAULT_INTELLIGENCE_SECTIONS[(index + 1) % VAULT_INTELLIGENCE_SECTIONS.length]!;
      } else if (event.key === 'ArrowLeft') {
        nextSection = VAULT_INTELLIGENCE_SECTIONS[
          (index - 1 + VAULT_INTELLIGENCE_SECTIONS.length) % VAULT_INTELLIGENCE_SECTIONS.length
        ]!;
      } else if (event.key === 'Home') {
        nextSection = VAULT_INTELLIGENCE_SECTIONS[0]!;
      } else if (event.key === 'End') {
        nextSection = VAULT_INTELLIGENCE_SECTIONS[VAULT_INTELLIGENCE_SECTIONS.length - 1]!;
      }
      if (!nextSection) return;
      event.preventDefault();
      setActiveSection(nextSection);
      const nextButton = document.getElementById(`vi-tab-${nextSection}`);
      if (nextButton instanceof HTMLElement) nextButton.focus();
    },
    [],
  );

  // Keep the selected recipe valid as the live collection changes.
  useEffect(() => {
    if (recipes.length === 0) {
      if (selectedRecipeId !== null) setSelectedRecipeId(null);
      return;
    }
    if (selectedRecipeId && recipes.some((recipe) => recipe.id === selectedRecipeId)) return;
    if (initialSelectedRecipeId && recipes.some((recipe) => recipe.id === initialSelectedRecipeId)) {
      setSelectedRecipeId(initialSelectedRecipeId);
      return;
    }
    const firstLegacy = recipes.find((recipe) => assessRecipeHealth(recipe).status === 'legacy');
    const firstIncomplete = recipes.find((recipe) => assessRecipeHealth(recipe).status === 'incomplete');
    setSelectedRecipeId(firstLegacy?.id || firstIncomplete?.id || recipes[0]!.id);
  }, [initialSelectedRecipeId, recipes, selectedRecipeId]);

  useEffect(() => {
    if (initialSelectedRecipeId) {
      setSelectedRecipeId(initialSelectedRecipeId);
      setActiveSection(initialSection ?? 'recovery');
    }
  }, [initialSelectedRecipeId, initialSection]);

  useEffect(() => {
    if (recipes.length === 0) {
      if (relationshipSourceId !== null) setRelationshipSourceId(null);
      return;
    }
    if (relationshipSourceId && recipes.some((recipe) => recipe.id === relationshipSourceId)) return;
    setRelationshipSourceId(
      initialSelectedRecipeId && recipes.some((recipe) => recipe.id === initialSelectedRecipeId)
        ? initialSelectedRecipeId
        : recipes[0]!.id,
    );
  }, [initialSelectedRecipeId, recipes, relationshipSourceId]);

  // ---- Read-only CKI-01 investigation capability (no conversational turn) ----
  const fallbackVaultCapability = useMemo(
    () =>
      createShisoVaultCapability({
        getRecipes: () => recipes,
        getNoteCount: () => 0,
        getIdentity: () => ({ id: 'vault-intelligence-workspace-local', source: 'personal' }),
        getLifecycleId: () => 'vault-intelligence-workspace-local',
      }),
    [recipes],
  );
  const activeVaultCapability = vaultCapabilities ?? fallbackVaultCapability;
  activeVaultCapabilityRef.current = activeVaultCapability;
  const recoveryVaultSession = vaultSessionBindingOf(activeVaultCapability);
  selectedRecipeIdRef.current = selectedRecipeId;

  const selectedRecipe = useMemo(
    () => recipes.find((recipe) => recipe.id === selectedRecipeId) ?? null,
    [recipes, selectedRecipeId],
  );
  const selectedHealthReport = useMemo(
    () => (selectedRecipe ? assessRecipeHealth(selectedRecipe) : null),
    [selectedRecipe],
  );
  // Recovered metadata is only valid for the recipe + Vault session that
  // produced it, and only while that request is still the current one.
  const recoveredData =
    recoveredEvidence
    && recoveredEvidence.recipeId === selectedRecipeId
    && recoveredEvidence.vaultSession === recoveryVaultSession
    && recoveredEvidence.requestId === recoveryRequestIdRef.current
      ? recoveredEvidence.data
      : null;

  // Invalidate in-flight recovery and clear evidence when the selected recipe
  // or live Vault session changes.
  useEffect(() => {
    recoveryRequestIdRef.current += 1;
    setRecoveredEvidence(null);
    setRecoveryError(null);
    setSaveSuccessNotice(null);
    setIsRecovering(false);
  }, [selectedRecipeId, recoveryVaultSession]);

  // Filtered reports for the recovery queue.
  const filteredReports = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return vaultHealth.reports.filter((report) => {
      if (healthFilter !== 'all' && report.status !== healthFilter) return false;
      if (missingFieldFilter && !report.missingFields.includes(missingFieldFilter)) return false;
      if (query) {
        return (
          report.recipeTitle.toLowerCase().includes(query)
          || report.fileName.toLowerCase().includes(query)
          || report.missingFields.some((field) => field.toLowerCase().includes(query)
            || metadataFieldLabel(field).toLowerCase().includes(query))
        );
      }
      return true;
    });
  }, [vaultHealth, healthFilter, missingFieldFilter, searchQuery]);

  // ---- Vault Intelligence Image Recovery (v0.7 2B) -------------------------
  // Controller lifecycle: a fresh session per mount/support change. close() on
  // unmount/close advances the epoch so late generation/save results can never
  // repopulate the UI.
  const [imageRecoveryState, setImageRecoveryState] = useState<RecipeImageRecoveryState>({ phase: 'idle' });
  const imageControllerRef = useRef<RecipeImageRecoveryController | null>(null);
  const pendingImageSaveRecipeIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!imageRecovery || !isImageRecoverySupported(imageRecovery)) {
      imageControllerRef.current?.close();
      imageControllerRef.current = null;
      setImageRecoveryState({ phase: 'idle' });
      return;
    }
    const controller = new RecipeImageRecoveryController({
      network,
      support: imageRecovery,
      onState: setImageRecoveryState,
      onSaved: (result) => {
        const recipeId = pendingImageSaveRecipeIdRef.current;
        pendingImageSaveRecipeIdRef.current = null;
        if (recipeId) onRecipeImageSaved?.(recipeId, result.imagePath);
      },
    });
    imageControllerRef.current = controller;
    setImageRecoveryState(controller.getState());
    return () => {
      controller.close();
      imageControllerRef.current = null;
    };
  }, [network, imageRecovery, onRecipeImageSaved]);

  // Live selected-recipe image-health finding via assessRecipeImageHealth
  // (canonical truth is the recipe.image field + asset boundary — NEVER getRecipeImage()).
  const [selectedImageHealth, setSelectedImageHealth] = useState<RecipeImageHealth | null>(null);
  useEffect(() => {
    let cancelled = false;
    setSelectedImageHealth(null);
    if (!selectedRecipe) return;
    assessRecipeImageHealth({ image: selectedRecipe.image }, { asset: imageRecovery?.asset }).then((health) => {
      if (!cancelled) setSelectedImageHealth(health);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedRecipe, imageRecovery?.asset]);

  // Collection-wide image inventory (deterministic, local-only: no network I/O,
  // no generation and no replacement). Scanning every recipe proves all four
  // owner-facing health groups across the live collection.
  const [imageInventory, setImageInventory] = useState<ImageInventoryState>({
    loading: false,
    entries: [],
    scanned: 0,
    total: 0,
  });
  const imageAsset = imageRecovery?.asset;
  useEffect(() => {
    let cancelled = false;
    const recipeList = recipes.slice();
    if (recipeList.length === 0) {
      setImageInventory({ loading: false, entries: [], scanned: 0, total: 0 });
      return;
    }
    setImageInventory({ loading: true, entries: [], scanned: 0, total: recipeList.length });
    void (async () => {
      const entries: ImageInventoryEntry[] = [];
      for (const recipe of recipeList) {
        if (cancelled) return;
        let health: RecipeImageHealth;
        try {
          health = await assessRecipeImageHealth({ image: recipe.image }, { asset: imageAsset });
        } catch {
          const imageRef = typeof recipe.image === 'string' ? recipe.image.trim() : '';
          health = imageRef
            ? {
                kind: 'unverifiable_local',
                imageRef,
                deterministic: true,
                reason: 'The image reference could not be assessed on this surface.',
              }
            : {
                kind: 'missing',
                deterministic: true,
                reason: 'No image is assigned to this recipe.',
              };
        }
        if (cancelled) return;
        entries.push({
          recipe,
          health,
          category: imageHealthCategory(health.kind),
        });
        if (!cancelled) {
          setImageInventory({
            loading: true,
            entries: entries.slice(),
            scanned: entries.length,
            total: recipeList.length,
          });
        }
      }
      if (!cancelled) {
        setImageInventory({
          loading: false,
          entries,
          scanned: entries.length,
          total: recipeList.length,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [recipes, imageAsset]);

  const imageInventoryCounts = useMemo(() => {
    const counts: Record<ImageHealthCategory, number> = {
      missing: 0,
      healthy: 0,
      broken: 0,
      unverifiable: 0,
    };
    for (const entry of imageInventory.entries) counts[entry.category] += 1;
    return counts;
  }, [imageInventory.entries]);

  const selectedImageEntry = useMemo(
    () => imageInventory.entries.find((entry) => entry.recipe.id === selectedRecipeId) ?? null,
    [imageInventory.entries, selectedRecipeId],
  );
  const displayedImageHealth = selectedImageEntry?.health ?? selectedImageHealth;

  const filteredImageEntries = useMemo(() => {
    const query = imageSearch.trim().toLowerCase();
    return imageInventory.entries.filter((entry) => {
      if (imageFilter !== 'all' && entry.category !== imageFilter) return false;
      if (!query) return true;
      return (
        entry.recipe.title.toLowerCase().includes(query)
        || entry.recipe.fileName.toLowerCase().includes(query)
        || imageRefText(entry.recipe).toLowerCase().includes(query)
        || imageHealthDetailLabel(entry.health.kind).toLowerCase().includes(query)
        || (entry.health.reason ?? '').toLowerCase().includes(query)
      );
    });
  }, [imageInventory.entries, imageFilter, imageSearch]);

  const canGenerateImage =
    isImageRecoverySupported(imageRecovery) &&
    imageRecovery.supportsAuthoritativeImagePersistence !== false;
  const handleImageGenerate = useCallback(() => {
    if (selectedRecipe && imageControllerRef.current) void imageControllerRef.current.generate(selectedRecipe);
  }, [selectedRecipe]);
  const handleImageSave = useCallback(() => {
    if (selectedRecipe && imageControllerRef.current) {
      pendingImageSaveRecipeIdRef.current = selectedRecipe.id;
      void imageControllerRef.current.save(selectedRecipe);
    }
  }, [selectedRecipe]);
  const handleImageConfirm = useCallback(() => {
    if (selectedRecipe && imageControllerRef.current) void imageControllerRef.current.confirm(selectedRecipe);
  }, [selectedRecipe]);
  const handleImageRegenerate = useCallback(() => {
    if (selectedRecipe && imageControllerRef.current) void imageControllerRef.current.regenerate(selectedRecipe);
  }, [selectedRecipe]);
  const handleImageCancel = useCallback(() => {
    void imageControllerRef.current?.cancel();
  }, []);
  const handleCloseWorkspace = useCallback(() => {
    imageControllerRef.current?.close();
    onClose();
  }, [onClose]);

  // Secure transient preview (F1): managed object URL built from authenticated
  // NetworkAdapter.getBytes bytes; revoked on token change, cancellation,
  // close, and unmount. An adapter without a binary path fails closed.
  const previewToken = imageRecoveryState.preview?.token;
  const [securePreviewUrl, setSecurePreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setSecurePreviewUrl(null);
    if (!previewToken) return;
    (async () => {
      const viaAdapter = await fetchGeneratedPreviewBytes(network, previewToken);
      if (cancelled) return;
      if (!viaAdapter) return; // fail closed: bounded placeholder stays
      url = createTemporaryPreviewUrl(
        new Blob([viaAdapter.bytes.slice()], { type: viaAdapter.contentType }),
        'vault-intelligence-preview',
      );
      if (cancelled) {
        releaseTemporaryPreviewUrl(url);
        return;
      }
      setSecurePreviewUrl(url);
    })().catch(() => {
      /* bounded placeholder stays */
    });
    return () => {
      cancelled = true;
      if (url) releaseTemporaryPreviewUrl(url);
    };
  }, [network, previewToken]);
  // -------------------------------------------------------------------------

  // Derive the active source recipe and run both CKI-01 investigation modes
  // directly. These calls are synchronous, deterministic and strictly read-only.
  const similarInvestigation = useMemo<ShisoVaultInvestigationResult | null>(() => {
    if (!relationshipSourceId || typeof activeVaultCapability.investigateRecipes !== 'function') return null;
    try {
      return activeVaultCapability.investigateRecipes({
        mode: 'similar',
        source_recipe_id: relationshipSourceId,
        limit: 8,
      });
    } catch {
      return null;
    }
  }, [activeVaultCapability, recipes, relationshipSourceId]);

  const sharedInvestigation = useMemo<ShisoVaultInvestigationResult | null>(() => {
    if (typeof activeVaultCapability.investigateRecipes !== 'function') return null;
    try {
      return activeVaultCapability.investigateRecipes({ mode: 'shared' });
    } catch {
      return null;
    }
  }, [activeVaultCapability, recipes]);

  const relationshipSourceOptions = useMemo(
    () =>
      recipes.slice().sort((left, right) =>
        left.title.localeCompare(right.title, undefined, { sensitivity: 'base' }),
      ),
    [recipes],
  );
  const relationshipTitleFor = useCallback(
    (recipeId: string) =>
      recipeRelationshipMap.get(recipeId)?.title
      ?? sharedInvestigation?.recipe_summaries?.find((summary) => summary.id === recipeId)?.title
      ?? recipeId,
    [recipeRelationshipMap, sharedInvestigation],
  );
  const similarCoverage = describeInvestigationCoverage(similarInvestigation);
  const sharedCoverage = describeInvestigationCoverage(sharedInvestigation);

  // ---- Recovery handlers (preserved canonical save behavior) ----------------
  const currentRecoveryVaultSession = (): string => {
    const capability = activeVaultCapabilityRef.current;
    return capability ? vaultSessionBindingOf(capability) : recoveryVaultSession;
  };

  const isCurrentRecoveryRequest = (
    requestId: number,
    recipeId: string,
    vaultSession: string,
  ): boolean =>
    recoveryRequestIdRef.current === requestId
    && selectedRecipeIdRef.current === recipeId
    && currentRecoveryVaultSession() === vaultSession;

  const handleTriggerRecovery = async (recipe: ObsidianRecipe) => {
    const requestId = recoveryRequestIdRef.current + 1;
    recoveryRequestIdRef.current = requestId;
    const originRecipeId = recipe.id;
    const originVaultSession = currentRecoveryVaultSession();
    setIsRecovering(true);
    setRecoveryError(null);
    setSaveSuccessNotice(null);
    setRecoveredEvidence(null);

    try {
      const payload = {
        title: recipe.title,
        rawMarkdown: recipe.rawMarkdown,
        ingredients: recipe.ingredients,
        instructions: recipe.instructions,
        existingMetadata: {
          prepTime: recipe.prepTime,
          cookTime: recipe.cookTime,
          totalTime: recipe.totalTime,
          servings: recipe.servings,
          calories: recipe.calories,
          category: recipe.category,
          cuisine: recipe.cuisine,
          difficulty: recipe.difficulty,
          tags: recipe.tags,
        },
      };

      const res = await network.post<{ recovered?: any; error?: string }>(
        '/api/recover-metadata',
        payload,
        await buildAiSelectionRequestOptions(),
      );

      if (!isCurrentRecoveryRequest(requestId, originRecipeId, originVaultSession)) return;

      if (!res.ok) {
        throw new Error(
          (res.data as { error?: string } | undefined)?.error || `Server returned error (${res.status})`,
        );
      }

      const data = res.data;
      if (data?.recovered) {
        setRecoveredEvidence({
          recipeId: originRecipeId,
          vaultSession: originVaultSession,
          requestId,
          data: data.recovered,
        });
        // Default only independently supported missing fields. Category,
        // cuisine, tags, calories, and nutrition remain explicit opt-ins.
        const missing = assessRecipeHealth(recipe).missingFields;
        setAcceptedFields(defaultAcceptedRecoveredFields(data.recovered, missing));
      } else {
        throw new Error('No metadata recovery payload returned from server.');
      }
    } catch (err: any) {
      if (!isCurrentRecoveryRequest(requestId, originRecipeId, originVaultSession)) return;
      console.error('Metadata recovery failed:', err);
      setRecoveryError(err?.message || 'Failed to recover recipe metadata.');
    } finally {
      if (recoveryRequestIdRef.current === requestId) setIsRecovering(false);
    }
  };

  const handleSaveRecoveredFields = async () => {
    if (!selectedRecipe || !recoveredEvidence) return;

    const evidenceRequestId = recoveredEvidence.requestId;
    const evidenceVaultSession = recoveredEvidence.vaultSession;
    if (
      recoveredEvidence.recipeId !== selectedRecipe.id
      || !isCurrentRecoveryRequest(evidenceRequestId, selectedRecipe.id, evidenceVaultSession)
    ) {
      setRecoveredEvidence(null);
      return;
    }

    const evidenceData = recoveredEvidence.data;
    const acceptedKeys = (Object.keys(acceptedFields) as (keyof RecoveredRecipeMetadata)[]).filter(
      (key) => acceptedFields[key] && evidenceData[key],
    );

    if (acceptedKeys.length === 0) {
      setRecoveryError('Please check at least one recovered field to save.');
      return;
    }

    try {
      const merged = mergeRecoveredMetadata(selectedRecipe, evidenceData, acceptedKeys);
      await onSaveRecipe(merged);
      if (!isCurrentRecoveryRequest(evidenceRequestId, selectedRecipe.id, evidenceVaultSession)) return;
      setSaveSuccessNotice(
        `Successfully saved ${acceptedKeys.length} recovered metadata fields to "${selectedRecipe.title}".`,
      );
      setRecoveredEvidence(null);
    } catch (err: any) {
      if (!isCurrentRecoveryRequest(evidenceRequestId, selectedRecipe.id, evidenceVaultSession)) return;
      setRecoveryError(`Failed to save to vault: ${err?.message ?? err}`);
    }
  };

  const handleBulkRecoverAll = async () => {
    const targetRecipes = recipes.filter((recipe) => {
      const status = assessRecipeHealth(recipe).status;
      return status === 'legacy' || status === 'incomplete';
    });

    if (targetRecipes.length === 0) {
      alert('All recipes in your vault already have complete or mostly complete metadata!');
      return;
    }

    const confirmMsg = `Recover metadata for ${targetRecipes.length} legacy/incomplete recipes using AI and culinary inference?`;
    if (!window.confirm(confirmMsg)) return;

    setIsBatchRunning(true);
    setBatchProgress({ current: 0, total: targetRecipes.length, success: 0 });

    const updatedRecipes: ObsidianRecipe[] = [];

    for (let i = 0; i < targetRecipes.length; i += 1) {
      const rec = targetRecipes[i]!;
      setBatchProgress({ current: i + 1, total: targetRecipes.length, success: updatedRecipes.length });

      try {
        const payload = {
          title: rec.title,
          rawMarkdown: rec.rawMarkdown,
          ingredients: rec.ingredients,
          instructions: rec.instructions,
          existingMetadata: {
            prepTime: rec.prepTime,
            cookTime: rec.cookTime,
            totalTime: rec.totalTime,
            servings: rec.servings,
            calories: rec.calories,
            category: rec.category,
            cuisine: rec.cuisine,
            difficulty: rec.difficulty,
            tags: rec.tags,
          },
        };

        const res = await network.post<{ recovered?: any; error?: string }>(
          '/api/recover-metadata',
          payload,
          await buildAiSelectionRequestOptions(),
        );

        if (res.ok) {
          const data = res.data;
          if (data?.recovered) {
            const missing = assessRecipeHealth(rec).missingFields;
            // Bulk recovery applies ONLY independently supported, high-confidence
            // explicit/body-parsed values. Guesses stay in per-recipe review.
            const fieldsToAccept = selectBatchAcceptedRecoveredFields(data.recovered, missing);
            if (fieldsToAccept.length === 0) continue;
            const merged = mergeRecoveredMetadata(rec, data.recovered, fieldsToAccept);
            updatedRecipes.push(merged);
            await onSaveRecipe(merged);
          }
        }
      } catch (err) {
        console.warn(`Batch recovery error on ${rec.title}:`, err);
      }
    }

    setIsBatchRunning(false);
    setSaveSuccessNotice(`Batch recovery finished! Updated ${updatedRecipes.length} recipe notes in your vault.`);
  };

  const getStatusBadge = (status: MetadataHealthStatus) => {
    const meta = METADATA_STATUS_META[status];
    return (
      <span className={`kc-vi-badge ${meta.badgeClass}`}>
        {status === 'complete' ? (
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
        ) : status === 'mostly_complete' ? (
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
        ) : status === 'incomplete' ? (
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <FileQuestion className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>{meta.label}</span>
      </span>
    );
  };

  const getConfidenceBadge = (confidence: RecoveryConfidence) => {
    switch (confidence) {
      case 'high':
        return <span className="kc-vi-badge kc-vi-badge--success">High confidence</span>;
      case 'medium':
        return <span className="kc-vi-badge kc-vi-badge--warning">Medium confidence</span>;
      case 'low':
      default:
        return <span className="kc-vi-badge kc-vi-badge--neutral">Estimated</span>;
    }
  };

  const imageRecoveryBusy =
    imageRecoveryState.phase === 'quoting'
    || imageRecoveryState.phase === 'generating'
    || imageRecoveryState.phase === 'saving';

  const openRelatedRecipe = useCallback(
    (recipeId: string) => {
      if (onOpenRecipe) onOpenRecipe(recipeId);
    },
    [onOpenRecipe],
  );

  const activeTabBadgeCounts: Partial<Record<VaultIntelligenceSection, number>> = {
    recovery: vaultHealth.legacyCount + vaultHealth.incompleteCount,
    images: imageInventory.loading ? 0 : imageInventoryCounts.missing + imageInventoryCounts.broken,
  };

  return (
    <div
      ref={workspaceRef}
      id="vault-intelligence-workspace"
      data-testid="vault-intelligence-workspace"
      className="kc-vi-workspace mx-auto w-full max-w-7xl"
    >
      {/* Editorial workspace introduction */}
      <header className="kc-vi-hero">
        <div className="kc-vi-hero-copy">
          <p className="kc-vi-eyebrow">The Kitchen Codex · Signature Edition</p>
          <h1 className="kc-vi-title font-serif">Vault Intelligence</h1>
          <p className="kc-vi-deck">
            A dedicated, read-only view of your collection&apos;s metadata health, culinary
            relationships and imagery. Investigate freely — nothing changes in your Vault unless
            you explicitly review and save it.
          </p>
        </div>
        <div className="kc-vi-hero-actions">
          <div className="kc-vi-readonly-note" role="note">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <strong>Read-only by default.</strong> Browsing and investigations never rewrite notes
              or change your active recipe.
            </span>
          </div>
          <div className="kc-vi-hero-buttons">
            <button
              id="vi-auto-recover-missing"
              type="button"
              onClick={handleBulkRecoverAll}
              disabled={
                isBatchRunning
                || (vaultHealth.legacyCount === 0 && vaultHealth.incompleteCount === 0)
              }
              className="kc-vi-primary-btn"
              title="Scan and recover all legacy and incomplete recipe notes"
            >
              {isBatchRunning ? (
                <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Zap className="h-4 w-4" aria-hidden="true" />
              )}
              <span>
                {isBatchRunning
                  ? `Processing ${batchProgress.current}/${batchProgress.total}...`
                  : 'Auto-Recover Missing'}
              </span>
            </button>
            <button
              id="vi-back-btn"
              type="button"
              onClick={handleCloseWorkspace}
              className="kc-vi-back-btn"
              title="Back to the previous view"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back</span>
            </button>
          </div>
        </div>
      </header>

      {/* Section navigation — compact numbered editorial tabs */}
      <nav className="kc-vi-tabs" role="tablist" aria-label="Vault Intelligence sections">
        {SECTION_TABS.map((tab) => {
          const Icon = tab.icon;
          const selected = activeSection === tab.id;
          const badgeCount = activeTabBadgeCounts[tab.id] ?? 0;
          return (
            <button
              key={tab.id}
              id={`vi-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`vi-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className="kc-vi-tab"
              onClick={() => switchSection(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, tab.id)}
            >
              <span className="kc-vi-tab-index" aria-hidden="true">{tab.index}</span>
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="kc-vi-tab-text">
                <span className="kc-vi-tab-label">{tab.label}</span>
                <span className="kc-vi-tab-sub">{tab.subtitle}</span>
              </span>
              {badgeCount > 0 && (
                <span className="kc-vi-tab-count" aria-label={`${badgeCount} items need attention`}>
                  {badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {saveSuccessNotice && (
        <div className="kc-vi-notice kc-vi-notice--success" role="status">
          <span className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{saveSuccessNotice}</span>
          </span>
          <button
            type="button"
            onClick={() => setSaveSuccessNotice(null)}
            className="kc-vi-quiet-btn"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="kc-vi-body">
        {/* =================================================================
            01 · OVERVIEW
           ================================================================= */}
        {activeSection === 'overview' && (
          <section
            id="vi-panel-overview"
            role="tabpanel"
            aria-labelledby="vi-tab-overview"
            className="kc-vi-section"
          >
            <div className="kc-vi-section-head">
              <div>
                <p className="kc-vi-eyebrow">Collection intelligence</p>
                <h2 className="kc-vi-section-title font-serif">The shape of your cookbook</h2>
                <p className="kc-vi-section-deck">
                  Every statistic below is derived from the currently loaded Vault recipes —
                  metadata health, missing fields, authored cuisines and categories.
                </p>
              </div>
              <span className="kc-vi-section-meta">
                {overview.totalRecipes} {overview.totalRecipes === 1 ? 'recipe' : 'recipes'} surveyed
              </span>
            </div>

            <div className="kc-vi-stats-grid" data-testid="vi-overview-stats">
              <div className="kc-vi-stat">
                <span className="kc-vi-stat-label">Recipes</span>
                <span className="kc-vi-stat-value font-serif" data-testid="vi-stat-recipes">
                  {overview.totalRecipes}
                </span>
                <span className="kc-vi-stat-note">Collection total</span>
              </div>
              <div className="kc-vi-stat">
                <span className="kc-vi-stat-label">Metadata health</span>
                <span className="kc-vi-stat-value font-serif" data-testid="vi-stat-health-score">
                  {overview.averageHealthScore}%
                </span>
                <span className="kc-vi-stat-note">Average quality score</span>
              </div>
              <div className="kc-vi-stat">
                <span className="kc-vi-stat-label">Distinct ingredients</span>
                <span className="kc-vi-stat-value font-serif" data-testid="vi-stat-ingredients">
                  {overview.distinctIngredients}
                </span>
                <span className="kc-vi-stat-note">
                  {overview.totalIngredientLines} authored ingredient {overview.totalIngredientLines === 1 ? 'line' : 'lines'}
                </span>
              </div>
              <div className="kc-vi-stat">
                <span className="kc-vi-stat-label">Needs recovery</span>
                <span className="kc-vi-stat-value font-serif" data-testid="vi-stat-needs-recovery">
                  {overview.needsRecoveryCount}
                </span>
                <span className="kc-vi-stat-note">Legacy or incomplete recipes</span>
              </div>
            </div>

            <div className="kc-vi-overview-grid">
              {/* Metadata health + recovery status */}
              <section className="kc-vi-panel kc-vi-health-panel" aria-labelledby="vi-health-heading">
                <div className="kc-vi-health-top">
                  <div className="kc-vi-health-copy">
                    <p className="kc-vi-eyebrow">Metadata health &amp; recovery status</p>
                    <h3 id="vi-health-heading" className="kc-vi-panel-title font-serif">
                      A clear view of what is complete
                    </h3>
                    <p className="kc-vi-panel-sub">
                      {overview.needsRecoveryCount > 0
                        ? `${overview.needsRecoveryCount} ${overview.needsRecoveryCount === 1 ? 'recipe needs' : 'recipes need'} metadata recovery; ${vaultHealth.completeCount} ${vaultHealth.completeCount === 1 ? 'recipe is' : 'recipes are'} complete.`
                        : `Every recipe is beyond the legacy/incomplete threshold — ${vaultHealth.completeCount} complete and ${vaultHealth.mostlyCompleteCount} mostly complete.`}
                    </p>
                  </div>
                  <div
                    className="kc-vi-score-ring"
                    role="img"
                    aria-label={`Average metadata health score ${overview.averageHealthScore} percent`}
                    style={{ ['--vi-score' as string]: `${overview.averageHealthScore}` } as React.CSSProperties}
                  >
                    <div className="kc-vi-score-inner">
                      <span className="kc-vi-score-value font-serif">{overview.averageHealthScore}%</span>
                      <span className="kc-vi-score-label">Health score</span>
                    </div>
                  </div>
                </div>

                <div className="kc-vi-status-grid">
                  {(['complete', 'mostly_complete', 'incomplete', 'legacy'] as const).map((status) => {
                    const meta = METADATA_STATUS_META[status];
                    const count = overview.statusCounts[status];
                    return (
                      <button
                        key={status}
                        id={`vi-status-${status}`}
                        type="button"
                        className="kc-vi-status-card"
                        data-status={status}
                        onClick={() => openRecovery({ status })}
                        aria-label={`Review ${meta.label.toLowerCase()} recipes (${count})`}
                      >
                        <span className="kc-vi-status-card-top">
                          <span className="kc-vi-status-card-label">{meta.label}</span>
                          <span className="kc-vi-status-card-count font-serif">{count}</span>
                        </span>
                        <span className="kc-vi-status-card-desc">{meta.shortDescription}</span>
                        <span className="kc-vi-link-btn">
                          Review in Recovery
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                      </button>
                    );
                  })}
                </div>

                {overview.missingMetadataRecipeCount > 0 && (
                  <p className="kc-vi-missing-callout" data-testid="vi-missing-metadata-summary">
                    <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      <strong>{overview.missingMetadataRecipeCount}</strong>{' '}
                      {overview.missingMetadataRecipeCount === 1 ? 'recipe has' : 'recipes have'} at
                      least one missing metadata field across{' '}
                      <strong>{overview.missingMetadataFieldCount}</strong>{' '}
                      {overview.missingMetadataFieldCount === 1 ? 'field type' : 'field types'}. Select a
                      field below to focus the Recovery queue.
                    </span>
                  </p>
                )}

                <div className="kc-vi-panel-actions">
                  <button
                    type="button"
                    className="kc-vi-primary-btn"
                    onClick={() => openRecovery({ status: 'all', missingField: null })}
                  >
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    Open Recovery workspace
                  </button>
                  <button
                    type="button"
                    className="kc-vi-secondary-btn"
                    onClick={() => switchSection('relationships')}
                  >
                    <Layers className="h-4 w-4" aria-hidden="true" />
                    Explore relationships
                  </button>
                </div>
              </section>

              {/* Metadata gaps */}
              <section className="kc-vi-panel" aria-labelledby="vi-gaps-heading">
                <div className="kc-vi-panel-head">
                  <div>
                    <p className="kc-vi-eyebrow">Missing metadata</p>
                    <h3 id="vi-gaps-heading" className="kc-vi-panel-title font-serif">
                      What the collection still lacks
                    </h3>
                    <p className="kc-vi-panel-sub">
                      Missing fields counted across every recipe. Select one to filter the Recovery
                      queue to the affected notes.
                    </p>
                  </div>
                </div>
                {overview.metadataGaps.length === 0 ? (
                  <p className="kc-vi-empty">
                    All tracked metadata fields are present across the collection.
                  </p>
                ) : (
                  <div className="kc-vi-gap-list" data-testid="vi-metadata-gaps">
                    {overview.metadataGaps.map((gap) => {
                      const percent = overview.totalRecipes > 0
                        ? Math.round((gap.count / overview.totalRecipes) * 100)
                        : 0;
                      return (
                        <button
                          key={gap.field}
                          id={`vi-missing-field-${gap.field}`}
                          type="button"
                          className="kc-vi-gap-row"
                          onClick={() => openRecovery({ status: 'all', missingField: gap.field })}
                          aria-label={`Review ${gap.count} ${gap.label} gaps in Recovery`}
                        >
                          <span className="kc-vi-gap-label">{gap.label}</span>
                          <span className="kc-vi-gap-bar" aria-hidden="true">
                            <span
                              className="kc-vi-gap-fill"
                              style={{ width: `${Math.max(percent, gap.count > 0 ? 4 : 0)}%` }}
                            />
                          </span>
                          <span className="kc-vi-gap-count">{gap.count}</span>
                          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="kc-vi-unknown-summary" data-testid="vi-unknown-metadata-summary">
                  <span>
                    <strong>Unknown cuisine:</strong> {overview.unknownCuisineCount}{' '}
                    {overview.unknownCuisineCount === 1 ? 'recipe' : 'recipes'}
                  </span>
                  <span>
                    <strong>Unclassified category:</strong> {overview.unclassifiedCategoryCount}{' '}
                    {overview.unclassifiedCategoryCount === 1 ? 'recipe' : 'recipes'}
                  </span>
                </div>
              </section>
            </div>

            <div className="kc-vi-overview-grid">
              {/* Cuisine distribution */}
              <section className="kc-vi-panel" aria-labelledby="vi-cuisine-heading">
                <div className="kc-vi-panel-head">
                  <div>
                    <p className="kc-vi-eyebrow">Collection distribution</p>
                    <h3 id="vi-cuisine-heading" className="kc-vi-panel-title font-serif">
                      Cuisines in this Vault
                    </h3>
                    <p className="kc-vi-panel-sub">
                      Authored cuisine values derived from the loaded recipes. Blank or
                      &ldquo;General&rdquo; values remain explicitly unknown.
                    </p>
                  </div>
                </div>
                <div className="kc-vi-dist-list" data-testid="vi-cuisine-distribution">
                  {overview.totalRecipes === 0 ? (
                    <p className="kc-vi-empty">No recipes are loaded.</p>
                  ) : overview.cuisineDistribution.length === 0 ? (
                    <p className="kc-vi-empty">All recipes have an unknown cuisine.</p>
                  ) : (
                    overview.cuisineDistribution.map((row) => {
                      const content = (
                        <>
                          <span className="kc-vi-dist-label">
                            {row.label}
                            {row.missing && <span className="kc-vi-chip kc-vi-chip--missing">Unknown</span>}
                          </span>
                          <span className="kc-vi-dist-track" aria-hidden="true">
                            <span
                              className={`kc-vi-dist-fill${row.missing ? ' kc-vi-dist-fill--missing' : ''}`}
                              style={{ width: `${Math.max(row.percent, row.count > 0 ? 4 : 0)}%` }}
                            />
                          </span>
                          <span className="kc-vi-dist-count">
                            {row.count} <small>{row.percent}%</small>
                          </span>
                        </>
                      );
                      return row.missing ? (
                        <button
                          key="unknown-cuisine"
                          type="button"
                          className="kc-vi-dist-row kc-vi-dist-row--button"
                          onClick={() => openRecovery({ status: 'all', missingField: 'cuisine' })}
                          aria-label={`Review ${row.count} recipes with unknown cuisine`}
                        >
                          {content}
                          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                        </button>
                      ) : (
                        <div key={row.label} className="kc-vi-dist-row">
                          {content}
                        </div>
                      );
                    })
                  )}
                </div>
                <p className="kc-vi-dist-note">
                  Unknown cuisine: <strong>{overview.unknownCuisineCount}</strong>{' '}
                  {overview.unknownCuisineCount === 1 ? 'recipe' : 'recipes'} · known distribution
                  covers {overview.authoredCuisineCount}.
                </p>
              </section>

              {/* Category distribution */}
              <section className="kc-vi-panel" aria-labelledby="vi-category-heading">
                <div className="kc-vi-panel-head">
                  <div>
                    <p className="kc-vi-eyebrow">Collection distribution</p>
                    <h3 id="vi-category-heading" className="kc-vi-panel-title font-serif">
                      Categories in this Vault
                    </h3>
                    <p className="kc-vi-panel-sub">
                      Authored category values derived from the loaded recipes. Blank or
                      &ldquo;General&rdquo; values remain explicitly unclassified.
                    </p>
                  </div>
                </div>
                <div className="kc-vi-dist-list" data-testid="vi-category-distribution">
                  {overview.totalRecipes === 0 ? (
                    <p className="kc-vi-empty">No recipes are loaded.</p>
                  ) : overview.categoryDistribution.length === 0 ? (
                    <p className="kc-vi-empty">All recipes have an unclassified category.</p>
                  ) : (
                    overview.categoryDistribution.map((row) => {
                      const content = (
                        <>
                          <span className="kc-vi-dist-label">
                            {row.label}
                            {row.missing && <span className="kc-vi-chip kc-vi-chip--missing">Unclassified</span>}
                          </span>
                          <span className="kc-vi-dist-track" aria-hidden="true">
                            <span
                              className={`kc-vi-dist-fill${row.missing ? ' kc-vi-dist-fill--missing' : ''}`}
                              style={{ width: `${Math.max(row.percent, row.count > 0 ? 4 : 0)}%` }}
                            />
                          </span>
                          <span className="kc-vi-dist-count">
                            {row.count} <small>{row.percent}%</small>
                          </span>
                        </>
                      );
                      return row.missing ? (
                        <button
                          key="unclassified-category"
                          type="button"
                          className="kc-vi-dist-row kc-vi-dist-row--button"
                          onClick={() => openRecovery({ status: 'all', missingField: 'category' })}
                          aria-label={`Review ${row.count} recipes with an unclassified category`}
                        >
                          {content}
                          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                        </button>
                      ) : (
                        <div key={row.label} className="kc-vi-dist-row">
                          {content}
                        </div>
                      );
                    })
                  )}
                </div>
                <p className="kc-vi-dist-note">
                  Unclassified category: <strong>{overview.unclassifiedCategoryCount}</strong>{' '}
                  {overview.unclassifiedCategoryCount === 1 ? 'recipe' : 'recipes'} · classified
                  distribution covers {overview.authoredCategoryCount}.
                </p>
              </section>
            </div>

            <div className="kc-vi-overview-grid">
              {/* Recipes needing attention */}
              <section className="kc-vi-panel" aria-labelledby="vi-attention-heading">
                <div className="kc-vi-panel-head">
                  <div>
                    <p className="kc-vi-eyebrow">Recovery findings</p>
                    <h3 id="vi-attention-heading" className="kc-vi-panel-title font-serif">
                      Recipes that need attention
                    </h3>
                    <p className="kc-vi-panel-sub">
                      Lowest metadata scores appear first. Select a recipe to open its recovery
                      review directly.
                    </p>
                  </div>
                </div>
                {overview.recipesNeedingRecovery.length === 0 ? (
                  <p className="kc-vi-empty">
                    Every recipe is complete. Open Recovery to review the full collection.
                  </p>
                ) : (
                  <div className="kc-vi-attention-list" data-testid="vi-attention-list">
                    {overview.recipesNeedingRecovery.slice(0, 5).map((report) => (
                      <button
                        key={report.recipeId}
                        id={`vi-attention-recipe-${report.recipeId}`}
                        type="button"
                        className="kc-vi-attention-row"
                        onClick={() => openRecovery({ status: 'all', missingField: null, recipeId: report.recipeId })}
                      >
                        <span className="kc-vi-attention-copy">
                          <span className="kc-vi-attention-title">{report.recipeTitle}</span>
                          <span className="kc-vi-attention-meta">
                            {report.missingFields.length > 0
                              ? `Missing: ${report.missingFields.map((field) => metadataFieldLabel(field)).join(', ')}`
                              : 'Complete metadata'}
                          </span>
                        </span>
                        <span className="kc-vi-attention-side">
                          <span className="kc-vi-attention-score">{report.healthScore}%</span>
                          {getStatusBadge(report.status)}
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
                {overview.recipesNeedingRecovery.length > 5 && (
                  <p className="kc-vi-dist-note">
                    +{overview.recipesNeedingRecovery.length - 5} more recipes appear in the
                    Recovery queue.
                  </p>
                )}
              </section>

              {/* Image inventory at a glance */}
              <section className="kc-vi-panel" aria-labelledby="vi-overview-images-heading">
                <div className="kc-vi-panel-head">
                  <div>
                    <p className="kc-vi-eyebrow">Image inventory</p>
                    <h3 id="vi-overview-images-heading" className="kc-vi-panel-title font-serif">
                      Collection imagery at a glance
                    </h3>
                    <p className="kc-vi-panel-sub">
                      Deterministic local image health for all loaded recipes. Healthy images are
                      never replaced automatically.
                    </p>
                  </div>
                </div>
                <div className="kc-vi-image-summary kc-vi-image-summary--compact">
                  {IMAGE_HEALTH_CATEGORIES.map((category) => (
                    <button
                      key={category}
                      type="button"
                      className="kc-vi-image-summary-card"
                      data-category={category}
                      onClick={() => {
                        setImageFilter(category);
                        setImageSearch('');
                        switchSection('images');
                      }}
                      aria-label={`Open ${imageHealthCategoryLabel(category)} images in Images`}
                    >
                      <span className="kc-vi-image-summary-count font-serif">
                        {imageInventory.loading ? '…' : imageInventoryCounts[category]}
                      </span>
                      <span className="kc-vi-image-summary-label">
                        {imageHealthCategoryLabel(category)}
                      </span>
                      <span className="kc-vi-image-summary-desc">
                        {imageHealthCategoryDescription(category)}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="kc-vi-panel-actions">
                  <button
                    type="button"
                    className="kc-vi-secondary-btn"
                    onClick={() => switchSection('images')}
                  >
                    <Image className="h-4 w-4" aria-hidden="true" />
                    Open image inventory
                  </button>
                </div>
                {imageInventory.loading && (
                  <p className="kc-vi-image-scan-status" role="status">
                    Inspecting images… {imageInventory.scanned} of {imageInventory.total} recipes checked.
                  </p>
                )}
              </section>
            </div>
          </section>
        )}

        {/* =================================================================
            02 · RELATIONSHIPS
           ================================================================= */}
        {activeSection === 'relationships' && (
          <section
            id="vi-panel-relationships"
            role="tabpanel"
            aria-labelledby="vi-tab-relationships"
            className="kc-vi-section"
          >
            <div className="kc-vi-section-head">
              <div>
                <p className="kc-vi-eyebrow">Read-only culinary relationships</p>
                <h2 className="kc-vi-section-title font-serif">Similar dishes &amp; shared ingredients</h2>
                <p className="kc-vi-section-deck">
                  Powered directly by the existing CKI-01 Vault investigation authority — the same
                  deterministic relationship index, dish-family evidence and meaningful
                  shared-ingredient rules used by SHISO, with no conversational round trip.
                </p>
              </div>
              <span className="kc-vi-section-meta">Read-only · No selection change</span>
            </div>

            {recipes.length === 0 ? (
              <div className="kc-vi-panel">
                <p className="kc-vi-empty">No recipes are loaded to investigate.</p>
              </div>
            ) : (
              <>
                <section className="kc-vi-panel kc-vi-source-panel" aria-labelledby="vi-source-heading">
                  <div className="kc-vi-panel-head">
                    <div>
                      <p className="kc-vi-eyebrow">Similar recipes</p>
                      <h3 id="vi-source-heading" className="kc-vi-panel-title font-serif">
                        Find culinary neighbors
                      </h3>
                      <p className="kc-vi-panel-sub">
                        Choose a source recipe. Similar dishes are ranked by dish family first,
                        then cuisine/course and meaningful shared ingredients.
                      </p>
                    </div>
                  </div>
                  <div className="kc-vi-source-controls">
                    <label htmlFor="vi-relationship-source" className="kc-vi-select-label">
                      Source recipe
                    </label>
                    <select
                      id="vi-relationship-source"
                      className="kc-vi-select"
                      value={relationshipSourceId ?? ''}
                      onChange={(event) => setRelationshipSourceId(event.target.value || null)}
                    >
                      {relationshipSourceOptions.map((recipe) => (
                        <option key={recipe.id} value={recipe.id}>
                          {recipe.title}
                        </option>
                      ))}
                    </select>
                    {similarInvestigation?.source_recipe && (
                      <div className="kc-vi-source-card" data-testid="vi-relationship-source-card">
                        <span className="kc-vi-source-card-title">
                          {similarInvestigation.source_recipe.title}
                        </span>
                        <span className="kc-vi-source-card-meta">
                          {[
                            similarInvestigation.source_recipe.dish_family
                              ? `${similarInvestigation.source_recipe.dish_family} family`
                              : null,
                            similarInvestigation.source_recipe.category || null,
                            similarInvestigation.source_recipe.cuisine || null,
                          ].filter(Boolean).join(' · ') || 'Sparse metadata · ingredient evidence only'}
                        </span>
                        {similarInvestigation.source_recipe.ingredient_preview.length > 0 && (
                          <span className="kc-vi-source-card-preview">
                            Key ingredients: {similarInvestigation.source_recipe.ingredient_preview.slice(0, 5).join(', ')}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div
                    className={`kc-vi-coverage ${similarInvestigation?.coverage_complete ? 'kc-vi-coverage--complete' : 'kc-vi-coverage--partial'}`}
                    role="status"
                    data-testid="vi-similar-coverage"
                  >
                    <span className="kc-vi-coverage-label">{similarCoverage.label}</span>
                    <span className="kc-vi-coverage-detail">{similarCoverage.detail}</span>
                  </div>
                </section>

                <div className="kc-vi-relationships-grid">
                  <section className="kc-vi-panel" aria-labelledby="vi-similar-heading">
                    <div className="kc-vi-panel-head">
                      <div>
                        <p className="kc-vi-eyebrow">Evidence-backed matches</p>
                        <h3 id="vi-similar-heading" className="kc-vi-panel-title font-serif">
                          Similar to {relationshipSourceId ? relationshipTitleFor(relationshipSourceId) : 'your recipe'}
                        </h3>
                        <p className="kc-vi-panel-sub">
                          {similarInvestigation?.similar?.length
                            ? `${similarInvestigation.similar.length} ${similarInvestigation.similar.length === 1 ? 'match' : 'matches'} from the current Vault scan.`
                            : 'No strongly similar recipes were returned by the relationship authority.'}
                        </p>
                      </div>
                    </div>
                    {!similarInvestigation ? (
                      <p className="kc-vi-empty">The read-only investigation authority is unavailable on this surface.</p>
                    ) : similarInvestigation.termination === 'source_not_found' || similarInvestigation.termination === 'invalid_request' ? (
                      <p className="kc-vi-empty">{similarInvestigation.message ?? 'Choose an available source recipe to investigate.'}</p>
                    ) : (similarInvestigation.similar?.length ?? 0) === 0 ? (
                      <p className="kc-vi-empty">
                        {similarInvestigation.message ?? 'No strongly similar recipes found in this Vault.'}
                      </p>
                    ) : (
                      <div className="kc-vi-similar-list" data-testid="vi-similar-list">
                        {similarInvestigation.similar!.map((entry) => {
                          const relatedRecipe = recipeRelationshipMap.get(entry.id);
                          return (
                            <article
                              key={entry.id}
                              className="kc-vi-similar-card"
                              data-testid={`vi-similar-${entry.id}`}
                            >
                              <div className="kc-vi-card-head">
                                <div className="min-w-0">
                                  <h4 className="kc-vi-card-title font-serif">{entry.title}</h4>
                                  <p className="kc-vi-card-meta">
                                    {[
                                      entry.dish_family ? `${entry.dish_family} family` : null,
                                      entry.category || null,
                                      entry.cuisine || null,
                                    ].filter(Boolean).join(' · ') || 'Culinary relationship'}
                                  </p>
                                </div>
                                <span className="kc-vi-score-pill" title="Culinary relationship score">
                                  {formatSimilarityPercent(entry.score)}
                                </span>
                              </div>
                              <p className="kc-vi-reason">
                                <ChefHat className="h-4 w-4 shrink-0" aria-hidden="true" />
                                <span>{entry.reason}</span>
                              </p>
                              <div className="kc-vi-shared-block">
                                <span className="kc-vi-shared-label">
                                  Shared meaningful ingredients
                                </span>
                                {entry.shared_ingredients.length > 0 ? (
                                  <span className="kc-vi-chip-row">
                                    {entry.shared_ingredients.map((ingredient) => (
                                      <span key={ingredient} className="kc-vi-chip kc-vi-chip--accent">
                                        {ingredient}
                                      </span>
                                    ))}
                                  </span>
                                ) : (
                                  <span className="kc-vi-shared-empty">
                                    Matched by culinary family/cuisine; no non-pantry shared ingredients.
                                  </span>
                                )}
                              </div>
                              <div className="kc-vi-card-actions">
                                <button
                                  type="button"
                                  className="kc-vi-quiet-btn"
                                  onClick={() => setRelationshipSourceId(entry.id)}
                                >
                                  Use as source
                                </button>
                                <button
                                  type="button"
                                  id={`vi-open-similar-${entry.id}`}
                                  className="kc-vi-open-btn"
                                  data-testid={`vi-open-similar-${entry.id}`}
                                  disabled={!relatedRecipe || !onOpenRecipe}
                                  onClick={() => relatedRecipe && openRelatedRecipe(relatedRecipe.id)}
                                >
                                  <BookOpen className="h-4 w-4" aria-hidden="true" />
                                  Open recipe
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  <section className="kc-vi-panel" aria-labelledby="vi-shared-heading">
                    <div className="kc-vi-panel-head">
                      <div>
                        <p className="kc-vi-eyebrow">Shared ingredients</p>
                        <h3 id="vi-shared-heading" className="kc-vi-panel-title font-serif">
                          Meaningful connections across the Vault
                        </h3>
                        <p className="kc-vi-panel-sub">
                          Only ingredients shared by two or more recipes are shown. Pantry staples
                          such as salt, oil, garlic and water are excluded by the relationship authority.
                        </p>
                      </div>
                    </div>
                    <div
                      className={`kc-vi-coverage ${sharedInvestigation?.coverage_complete ? 'kc-vi-coverage--complete' : 'kc-vi-coverage--partial'}`}
                      role="status"
                      data-testid="vi-shared-coverage"
                    >
                      <span className="kc-vi-coverage-label">{sharedCoverage.label}</span>
                      <span className="kc-vi-coverage-detail">{sharedCoverage.detail}</span>
                    </div>
                    {!sharedInvestigation ? (
                      <p className="kc-vi-empty">The read-only investigation authority is unavailable on this surface.</p>
                    ) : sharedInvestigation.termination === 'cancelled' || sharedInvestigation.termination === 'changed_source' || sharedInvestigation.termination === 'read_failed' ? (
                      <p className="kc-vi-empty">{sharedInvestigation.message ?? 'The Vault could not be investigated.'}</p>
                    ) : (
                      <>
                        {(sharedInvestigation.shared_ingredients?.length ?? 0) === 0 ? (
                          <p className="kc-vi-empty">
                            {sharedInvestigation.message ?? 'No meaningful shared ingredients were found across the Vault.'}
                          </p>
                        ) : (
                          <div className="kc-vi-shared-groups" data-testid="vi-shared-groups">
                            {sharedInvestigation.shared_ingredients!.map((group, groupIndex) => (
                              <article
                                key={group.ingredient}
                                className="kc-vi-shared-group"
                                data-testid={`vi-shared-group-${groupIndex}`}
                              >
                                <div className="kc-vi-shared-group-head">
                                  <h4 className="kc-vi-shared-group-title font-serif">{group.ingredient}</h4>
                                  <span className="kc-vi-chip kc-vi-chip--neutral">
                                    {group.recipe_count} {group.recipe_count === 1 ? 'recipe' : 'recipes'}
                                  </span>
                                </div>
                                <div className="kc-vi-shared-recipe-list">
                                  {group.recipe_ids.map((recipeId) => {
                                    const related = recipeRelationshipMap.get(recipeId);
                                    const title = relationshipTitleFor(recipeId);
                                    return (
                                      <button
                                        key={recipeId}
                                        type="button"
                                        className="kc-vi-recipe-link"
                                        data-testid={`vi-open-shared-${groupIndex}-${recipeId}`}
                                        disabled={!related || !onOpenRecipe}
                                        onClick={() => related && openRelatedRecipe(related.id)}
                                        title={`Open ${title}`}
                                      >
                                        <span>{title}</span>
                                        <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      </button>
                                    );
                                  })}
                                </div>
                                {group.omitted_recipe_count > 0 && (
                                  <p className="kc-vi-shared-empty">
                                    +{group.omitted_recipe_count} more {group.omitted_recipe_count === 1 ? 'recipe' : 'recipes'} use this ingredient.
                                  </p>
                                )}
                              </article>
                            ))}
                          </div>
                        )}
                        {typeof sharedInvestigation.omitted_shared_groups === 'number' && sharedInvestigation.omitted_shared_groups > 0 && (
                          <p className="kc-vi-dist-note">
                            +{sharedInvestigation.omitted_shared_groups} additional shared-ingredient groups are omitted from this bounded view.
                          </p>
                        )}

                        {(sharedInvestigation.pairs?.length ?? 0) > 0 && (
                          <div className="kc-vi-pairs-block">
                            <div className="kc-vi-pairs-head">
                              <p className="kc-vi-eyebrow">Strongest ingredient bridges</p>
                              <p className="kc-vi-panel-sub">
                                Recipe pairs ranked by shared meaningful ingredients and culinary overlap.
                              </p>
                            </div>
                            <div className="kc-vi-pairs-list" data-testid="vi-shared-pairs">
                              {sharedInvestigation.pairs!.map((pair, pairIndex) => (
                                <article key={`${pair.recipe_ids[0]}-${pair.recipe_ids[1]}-${pairIndex}`} className="kc-vi-pair-card">
                                  <div className="kc-vi-pair-recipes">
                                    <button
                                      type="button"
                                      className="kc-vi-recipe-link"
                                      disabled={!recipeRelationshipMap.get(pair.recipe_ids[0]) || !onOpenRecipe}
                                      onClick={() => {
                                        const related = recipeRelationshipMap.get(pair.recipe_ids[0]);
                                        if (related) openRelatedRecipe(related.id);
                                      }}
                                    >
                                      {relationshipTitleFor(pair.recipe_ids[0])}
                                    </button>
                                    <span className="kc-vi-pair-arrow" aria-hidden="true">↔</span>
                                    <button
                                      type="button"
                                      className="kc-vi-recipe-link"
                                      disabled={!recipeRelationshipMap.get(pair.recipe_ids[1]) || !onOpenRecipe}
                                      onClick={() => {
                                        const related = recipeRelationshipMap.get(pair.recipe_ids[1]);
                                        if (related) openRelatedRecipe(related.id);
                                      }}
                                    >
                                      {relationshipTitleFor(pair.recipe_ids[1])}
                                    </button>
                                  </div>
                                  <div className="kc-vi-pair-evidence">
                                    <span className="kc-vi-shared-label">
                                      {pair.shared_non_generic_count} shared meaningful {pair.shared_non_generic_count === 1 ? 'ingredient' : 'ingredients'}
                                    </span>
                                    <span className="kc-vi-chip-row">
                                      {pair.shared_ingredients.map((ingredient) => (
                                        <span key={ingredient} className="kc-vi-chip kc-vi-chip--accent">
                                          {ingredient}
                                        </span>
                                      ))}
                                    </span>
                                  </div>
                                </article>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </section>
                </div>
              </>
            )}
          </section>
        )}

        {/* =================================================================
            03 · RECOVERY
           ================================================================= */}
        {activeSection === 'recovery' && (
          <section
            id="vi-panel-recovery"
            role="tabpanel"
            aria-labelledby="vi-tab-recovery"
            className="kc-vi-section"
          >
            <div className="kc-vi-section-head">
              <div>
                <p className="kc-vi-eyebrow">Safe metadata review &amp; recovery</p>
                <h2 className="kc-vi-section-title font-serif">Review &amp; Recovery Queue</h2>
                <p className="kc-vi-section-deck">
                  Analyze individual recipes, review every suggestion with its confidence and
                  explanation, select only the fields you want, and save through the canonical
                  Vault write path. Wikilinks, callouts and note markdown stay intact.
                </p>
              </div>
              <span className="kc-vi-section-meta">
                {vaultHealth.legacyCount} legacy · {vaultHealth.incompleteCount} incomplete
              </span>
            </div>

            <div className="kc-vi-recovery-summary" aria-label="Recovery queue summary">
              <span><strong>{vaultHealth.legacyCount}</strong> legacy</span>
              <span><strong>{vaultHealth.incompleteCount}</strong> incomplete</span>
              <span><strong>{vaultHealth.mostlyCompleteCount}</strong> mostly complete</span>
              <span><strong>{vaultHealth.completeCount}</strong> complete</span>
            </div>

            <div className="kc-vi-recovery-grid">
              {/* Recovery queue */}
              <div className="kc-vi-panel kc-vi-recovery-queue">
                <div className="kc-vi-panel-head">
                  <div>
                    <p className="kc-vi-eyebrow">Recipe queue</p>
                    <h3 className="kc-vi-panel-title font-serif">Choose a recipe to review</h3>
                  </div>
                </div>
                <div className="kc-vi-filter-stack">
                  <div className="relative">
                    <Search className="kc-vi-search-icon" aria-hidden="true" />
                    <input
                      id="vi-recovery-search"
                      type="search"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Filter recovery queue by recipe or missing field..."
                      aria-label="Filter recovery queue"
                      className="kc-vi-search"
                    />
                  </div>
                  <div className="kc-vi-filter-row" role="group" aria-label="Filter recovery queue by health status">
                    {(['all', 'legacy', 'incomplete', 'mostly_complete', 'complete'] as const).map((filterVal) => (
                      <button
                        key={filterVal}
                        type="button"
                        id={`vi-health-filter-${filterVal}`}
                        aria-pressed={healthFilter === filterVal}
                        onClick={() => setHealthFilter(filterVal)}
                        className="kc-vi-filter-chip"
                      >
                        {filterVal === 'all'
                          ? 'All'
                          : filterVal === 'mostly_complete'
                            ? 'Mostly complete'
                            : METADATA_STATUS_META[filterVal].label}
                      </button>
                    ))}
                  </div>
                  {missingFieldFilter && (
                    <div className="kc-vi-active-filter" data-testid="vi-active-missing-filter">
                      <span>
                        Focused on missing field: <strong>{metadataFieldLabel(missingFieldFilter)}</strong>
                      </span>
                      <button
                        type="button"
                        className="kc-vi-quiet-btn"
                        onClick={() => setMissingFieldFilter(null)}
                      >
                        Clear field filter
                      </button>
                    </div>
                  )}
                </div>
                <p className="kc-vi-queue-count" role="status">
                  {filteredReports.length} of {vaultHealth.reports.length}{' '}
                  {vaultHealth.reports.length === 1 ? 'recipe' : 'recipes'} shown
                </p>
                <div className="kc-vi-queue-list">
                  {filteredReports.length === 0 ? (
                    <p className="kc-vi-empty">No recipes match this filter.</p>
                  ) : (
                    filteredReports.map((report) => {
                      const isSelected = selectedRecipeId === report.recipeId;
                      return (
                        <button
                          key={report.recipeId}
                          id={`vi-recovery-recipe-${report.recipeId}`}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setSelectedRecipeId(report.recipeId)}
                          className="kc-vi-queue-item"
                        >
                          <span className="kc-vi-queue-item-copy">
                            <span className="kc-vi-queue-title font-serif">{report.recipeTitle}</span>
                            <span className="kc-vi-queue-file">{report.fileName}</span>
                          </span>
                          <span className="kc-vi-queue-item-side">
                            {getStatusBadge(report.status)}
                            <span className="kc-vi-queue-score">
                              {report.healthScore}% · {report.missingFields.length > 0
                                ? `${report.missingFields.length} missing`
                                : 'metadata complete'}
                            </span>
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Selected recipe detail & recovery workflow */}
              <div className="kc-vi-panel kc-vi-recovery-detail">
                {selectedRecipe && selectedHealthReport ? (
                  <div className="space-y-5">
                    <div className="kc-vi-detail-head">
                      <div className="min-w-0">
                        <p className="kc-vi-eyebrow">Selected recipe</p>
                        <h3 className="kc-vi-detail-title font-serif">{selectedRecipe.title}</h3>
                        <div className="kc-vi-detail-meta">
                          {getStatusBadge(selectedHealthReport.status)}
                          <span>
                            Health score:{' '}
                            <strong className="font-mono">{selectedHealthReport.healthScore}%</strong>
                          </span>
                          <span className="kc-vi-queue-file">{selectedRecipe.fileName}</span>
                        </div>
                      </div>
                      <div className="kc-vi-detail-actions">
                        <button
                          id="vi-analyze-recipe"
                          type="button"
                          onClick={() => handleTriggerRecovery(selectedRecipe)}
                          disabled={isRecovering}
                          className="kc-vi-primary-btn"
                        >
                          {isRecovering ? (
                            <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                          ) : (
                            <Sparkles className="h-4 w-4" aria-hidden="true" />
                          )}
                          <span>{isRecovering ? 'Analyzing recipe...' : 'Analyze & Recover'}</span>
                        </button>
                        {onOpenRecipe && (
                          <button
                            type="button"
                            className="kc-vi-secondary-btn"
                            onClick={() => onOpenRecipe(selectedRecipe.id)}
                          >
                            <BookOpen className="h-4 w-4" aria-hidden="true" />
                            Open recipe
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Legacy markers */}
                    {selectedHealthReport.legacyMarkers.length > 0 && (
                      <div className="kc-vi-alert kc-vi-alert--warning">
                        <div className="kc-vi-alert-title">
                          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>Detected legacy patterns</span>
                        </div>
                        <ul className="kc-vi-alert-list">
                          {selectedHealthReport.legacyMarkers.map((marker, index) => (
                            <li key={index}>{marker}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Missing metadata chips — always explicit */}
                    <div id="vi-recovery-missing-fields" className="kc-vi-missing-fields-block" data-testid="vi-recovery-missing-fields">
                      <span className="kc-vi-shared-label">Missing or incomplete metadata</span>
                      {selectedHealthReport.missingFields.length > 0 ? (
                        <span className="kc-vi-chip-row">
                          {selectedHealthReport.missingFields.map((field) => (
                            <span key={field} className="kc-vi-chip kc-vi-chip--missing">
                              {metadataFieldLabel(field)}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <span className="kc-vi-shared-empty">All tracked metadata fields are present.</span>
                      )}
                    </div>

                    {recoveryError && (
                      <div className="kc-vi-alert kc-vi-alert--danger" role="alert">
                        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{recoveryError}</span>
                      </div>
                    )}

                    {/* Diff inspection / recovered fields */}
                    {recoveredData ? (
                      <div className="kc-vi-recovered-panel">
                        <div className="kc-vi-recovered-head">
                          <span>Recovered metadata fields</span>
                          <span className="kc-vi-recovered-hint">Check fields to accept into the note</span>
                        </div>
                        <div className="kc-vi-recovered-list">
                          {recoveredData.prepTime && (
                            <div className="kc-vi-recovered-row">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={Boolean(acceptedFields.prepTime)}
                                aria-label="Accept prep time"
                                data-testid="vi-accept-prepTime"
                                onClick={() => setAcceptedFields((previous) => ({ ...previous, prepTime: !previous.prepTime }))}
                                className="kc-vi-check"
                              >
                                {acceptedFields.prepTime ? <CheckSquare className="h-4 w-4" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
                              </button>
                              <div className="min-w-0">
                                <div className="kc-vi-recovered-field-head">
                                  <span className="kc-vi-recovered-field-name">Prep time</span>
                                  {getConfidenceBadge(recoveredData.prepTime.confidence)}
                                </div>
                                <div className="kc-vi-recovered-value">
                                  {recoveredData.prepTime.value}
                                  {selectedRecipe.prepTime && (
                                    <span className="kc-vi-recovered-was">(was: {selectedRecipe.prepTime})</span>
                                  )}
                                </div>
                                <p className="kc-vi-recovered-explanation">{recoveredData.prepTime.explanation}</p>
                              </div>
                            </div>
                          )}

                          {recoveredData.cookTime && (
                            <div className="kc-vi-recovered-row">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={Boolean(acceptedFields.cookTime)}
                                aria-label="Accept cook time"
                                data-testid="vi-accept-cookTime"
                                onClick={() => setAcceptedFields((previous) => ({ ...previous, cookTime: !previous.cookTime }))}
                                className="kc-vi-check"
                              >
                                {acceptedFields.cookTime ? <CheckSquare className="h-4 w-4" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
                              </button>
                              <div className="min-w-0">
                                <div className="kc-vi-recovered-field-head">
                                  <span className="kc-vi-recovered-field-name">Cook time</span>
                                  {getConfidenceBadge(recoveredData.cookTime.confidence)}
                                </div>
                                <div className="kc-vi-recovered-value">
                                  {recoveredData.cookTime.value}
                                  {selectedRecipe.cookTime && (
                                    <span className="kc-vi-recovered-was">(was: {selectedRecipe.cookTime})</span>
                                  )}
                                </div>
                                <p className="kc-vi-recovered-explanation">{recoveredData.cookTime.explanation}</p>
                              </div>
                            </div>
                          )}

                          {recoveredData.totalTime && (
                            <div className="kc-vi-recovered-row">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={Boolean(acceptedFields.totalTime)}
                                aria-label="Accept total time"
                                data-testid="vi-accept-totalTime"
                                onClick={() => setAcceptedFields((previous) => ({ ...previous, totalTime: !previous.totalTime }))}
                                className="kc-vi-check"
                              >
                                {acceptedFields.totalTime ? <CheckSquare className="h-4 w-4" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
                              </button>
                              <div className="min-w-0">
                                <div className="kc-vi-recovered-field-head">
                                  <span className="kc-vi-recovered-field-name">Total time</span>
                                  {getConfidenceBadge(recoveredData.totalTime.confidence)}
                                </div>
                                <div className="kc-vi-recovered-value">
                                  {recoveredData.totalTime.value}
                                  {selectedRecipe.totalTime && (
                                    <span className="kc-vi-recovered-was">(was: {selectedRecipe.totalTime})</span>
                                  )}
                                </div>
                                <p className="kc-vi-recovered-explanation">{recoveredData.totalTime.explanation}</p>
                              </div>
                            </div>
                          )}

                          {recoveredData.servings && (
                            <div className="kc-vi-recovered-row">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={Boolean(acceptedFields.servings)}
                                aria-label="Accept yield and servings"
                                data-testid="vi-accept-servings"
                                onClick={() => setAcceptedFields((previous) => ({ ...previous, servings: !previous.servings }))}
                                className="kc-vi-check"
                              >
                                {acceptedFields.servings ? <CheckSquare className="h-4 w-4" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
                              </button>
                              <div className="min-w-0">
                                <div className="kc-vi-recovered-field-head">
                                  <span className="kc-vi-recovered-field-name">Yield / servings</span>
                                  {getConfidenceBadge(recoveredData.servings.confidence)}
                                </div>
                                <div className="kc-vi-recovered-value">
                                  {recoveredData.servings.value} servings
                                  {selectedRecipe.servings && (
                                    <span className="kc-vi-recovered-was">(was: {selectedRecipe.servings})</span>
                                  )}
                                </div>
                                <p className="kc-vi-recovered-explanation">{recoveredData.servings.explanation}</p>
                              </div>
                            </div>
                          )}

                          {recoveredData.calories && (
                            <div className="kc-vi-recovered-row">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={Boolean(acceptedFields.calories)}
                                aria-label="Accept nutrition and calories"
                                data-testid="vi-accept-calories"
                                onClick={() => setAcceptedFields((previous) => ({ ...previous, calories: !previous.calories, nutrition: !previous.nutrition }))}
                                className="kc-vi-check"
                              >
                                {acceptedFields.calories ? <CheckSquare className="h-4 w-4" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
                              </button>
                              <div className="min-w-0">
                                <div className="kc-vi-recovered-field-head">
                                  <span className="kc-vi-recovered-field-name">Nutrition &amp; calories</span>
                                  {getConfidenceBadge(recoveredData.calories.confidence)}
                                </div>
                                <div className="kc-vi-recovered-value">
                                  ~{recoveredData.calories.value} kcal / serving
                                  {recoveredData.nutrition?.value && (
                                    <span className="kc-vi-recovered-was">
                                      batch total: P {recoveredData.nutrition.value.protein}g | C {recoveredData.nutrition.value.carbohydrates}g | F {recoveredData.nutrition.value.fat}g
                                    </span>
                                  )}
                                </div>
                                <p className="kc-vi-recovered-explanation">{recoveredData.calories.explanation}</p>
                              </div>
                            </div>
                          )}

                          {recoveredData.cuisine && (
                            <div className="kc-vi-recovered-row">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={Boolean(acceptedFields.cuisine)}
                                aria-label="Accept cuisine and category"
                                data-testid="vi-accept-cuisine"
                                onClick={() => setAcceptedFields((previous) => ({ ...previous, cuisine: !previous.cuisine, category: !previous.category }))}
                                className="kc-vi-check"
                              >
                                {acceptedFields.cuisine ? <CheckSquare className="h-4 w-4" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
                              </button>
                              <div className="min-w-0">
                                <div className="kc-vi-recovered-field-head">
                                  <span className="kc-vi-recovered-field-name">Cuisine &amp; category</span>
                                  {getConfidenceBadge(recoveredData.cuisine.confidence)}
                                </div>
                                <div className="kc-vi-recovered-value">
                                  {recoveredData.cuisine.value} • {recoveredData.category?.value || 'General'}
                                </div>
                                <p className="kc-vi-recovered-explanation">{recoveredData.cuisine.explanation}</p>
                              </div>
                            </div>
                          )}

                          {recoveredData.difficulty && (
                            <div className="kc-vi-recovered-row">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={Boolean(acceptedFields.difficulty)}
                                aria-label="Accept difficulty"
                                data-testid="vi-accept-difficulty"
                                onClick={() => setAcceptedFields((previous) => ({ ...previous, difficulty: !previous.difficulty }))}
                                className="kc-vi-check"
                              >
                                {acceptedFields.difficulty ? <CheckSquare className="h-4 w-4" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
                              </button>
                              <div className="min-w-0">
                                <div className="kc-vi-recovered-field-head">
                                  <span className="kc-vi-recovered-field-name">Difficulty</span>
                                  {getConfidenceBadge(recoveredData.difficulty.confidence)}
                                </div>
                                <div className="kc-vi-recovered-value">{recoveredData.difficulty.value}</div>
                                <p className="kc-vi-recovered-explanation">{recoveredData.difficulty.explanation}</p>
                              </div>
                            </div>
                          )}

                          {recoveredData.suggestedTags && recoveredData.suggestedTags.value.length > 0 && (
                            <div className="kc-vi-recovered-row">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={Boolean(acceptedFields.suggestedTags)}
                                aria-label="Accept suggested tags"
                                data-testid="vi-accept-suggestedTags"
                                onClick={() => setAcceptedFields((previous) => ({ ...previous, suggestedTags: !previous.suggestedTags }))}
                                className="kc-vi-check"
                              >
                                {acceptedFields.suggestedTags ? <CheckSquare className="h-4 w-4" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
                              </button>
                              <div className="min-w-0">
                                <div className="kc-vi-recovered-field-head">
                                  <span className="kc-vi-recovered-field-name">Obsidian tags</span>
                                  {getConfidenceBadge(recoveredData.suggestedTags.confidence)}
                                </div>
                                <div className="kc-vi-chip-row mt-1.5">
                                  {recoveredData.suggestedTags.value.map((tag) => (
                                    <span key={tag} className="kc-vi-chip kc-vi-chip--neutral">#{tag}</span>
                                  ))}
                                </div>
                                <p className="kc-vi-recovered-explanation">{recoveredData.suggestedTags.explanation}</p>
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="kc-vi-save-bar">
                          <button
                            type="button"
                            className="kc-vi-quiet-btn"
                            onClick={() => setRecoveredEvidence(null)}
                          >
                            Discard
                          </button>
                          <button
                            type="button"
                            id="vi-save-recovered-fields"
                            className="kc-vi-primary-btn"
                            onClick={handleSaveRecoveredFields}
                          >
                            <Check className="h-4 w-4" aria-hidden="true" />
                            <span>Save Accepted Fields to Note</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="kc-vi-analysis-empty">
                        <Sparkles className="h-7 w-7" aria-hidden="true" />
                        <div>
                          <h4 className="font-serif text-[19px]">Ready to analyze this recipe</h4>
                          <p>
                            Choose <strong>Analyze &amp; Recover</strong> to parse ingredient amounts and
                            cooking steps for estimated timings, servings, category and nutrition. Every
                            suggestion stays reviewable before anything is saved.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleTriggerRecovery(selectedRecipe)}
                          disabled={isRecovering}
                          className="kc-vi-secondary-btn"
                        >
                          Start Analysis
                        </button>
                      </div>
                    )}

                    <div className="kc-vi-recovery-image-block">
                      <div className="kc-vi-recovery-image-head">
                        <p className="kc-vi-eyebrow">Recipe image</p>
                        <button
                          type="button"
                          className="kc-vi-quiet-btn"
                          onClick={() => {
                            const entry = imageInventory.entries.find((item) => item.recipe.id === selectedRecipe.id);
                            if (entry) setImageFilter(entry.category);
                            switchSection('images');
                          }}
                        >
                          Open in Images inventory
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <RecipeImageFindingView
                        health={displayedImageHealth}
                        canGenerate={canGenerateImage}
                        unavailableReason={imageRecoveryUnavailableReason}
                        recoveryState={imageRecoveryState}
                        busy={imageRecoveryBusy}
                        onGenerate={handleImageGenerate}
                        onConfirm={handleImageConfirm}
                        onSave={handleImageSave}
                        onRegenerate={handleImageRegenerate}
                        onCancel={handleImageCancel}
                        previewUrl={securePreviewUrl}
                      />
                    </div>
                  </div>
                ) : (
                  <p className="kc-vi-empty">
                    Select a recipe from the recovery queue to inspect metadata health and recovery
                    suggestions.
                  </p>
                )}
              </div>
            </div>
          </section>
        )}

        {/* =================================================================
            04 · IMAGES
           ================================================================= */}
        {activeSection === 'images' && (
          <section
            id="vi-panel-images"
            role="tabpanel"
            aria-labelledby="vi-tab-images"
            className="kc-vi-section"
          >
            <div className="kc-vi-section-head">
              <div>
                <p className="kc-vi-eyebrow">Collection-wide image inventory</p>
                <h2 className="kc-vi-section-title font-serif">Recipe imagery &amp; safe recovery</h2>
                <p className="kc-vi-section-deck">
                  Inspect every recipe&apos;s canonical image reference, distinguish missing,
                  healthy, broken and unverifiable images, and use the existing preview,
                  confirmation and save workflow only where you explicitly choose to act.
                </p>
              </div>
              <span className="kc-vi-section-meta">No automatic replacement · No paid generation</span>
            </div>

            <div className="kc-vi-image-summary" data-testid="vi-image-summary">
              {IMAGE_HEALTH_CATEGORIES.map((category) => {
                const active = imageFilter === category;
                return (
                  <button
                    key={category}
                    id={`vi-image-filter-${category}`}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setImageFilter(active ? 'all' : category)}
                    className="kc-vi-image-summary-card"
                    data-category={category}
                  >
                    <span className="kc-vi-image-summary-count font-serif">
                      {imageInventory.loading && imageInventoryCounts[category] === 0 ? '…' : imageInventoryCounts[category]}
                    </span>
                    <span className="kc-vi-image-summary-label">
                      {imageHealthCategoryLabel(category)}
                    </span>
                    <span className="kc-vi-image-summary-desc">
                      {imageHealthCategoryDescription(category)}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="kc-vi-image-safeguard-note" role="note">
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                <strong>Healthy images are never replaced automatically.</strong> Generation is offered
                only for missing or broken local images when a writable Vault capability is present,
                starts only from an explicit button, and paid or variable quotes require confirmation.
              </span>
            </div>
            {imageInventory.loading && (
              <p className="kc-vi-image-scan-status" role="status">
                Inspecting collection images… {imageInventory.scanned} of {imageInventory.total} recipes checked.
              </p>
            )}

            <div className="kc-vi-image-layout">
              <div className="kc-vi-panel kc-vi-image-inventory">
                <div className="kc-vi-panel-head">
                  <div>
                    <p className="kc-vi-eyebrow">Image inventory</p>
                    <h3 className="kc-vi-panel-title font-serif">
                      {imageFilter === 'all'
                        ? 'All recipes'
                        : `${imageHealthCategoryLabel(imageFilter)} image references`}
                    </h3>
                    <p className="kc-vi-panel-sub">
                      {filteredImageEntries.length} of {imageInventory.entries.length} scanned{' '}
                      {imageInventory.entries.length === 1 ? 'recipe' : 'recipes'} shown.
                    </p>
                  </div>
                  {imageFilter !== 'all' && (
                    <button
                      type="button"
                      className="kc-vi-quiet-btn"
                      onClick={() => setImageFilter('all')}
                    >
                      Show all
                    </button>
                  )}
                </div>
                <div className="kc-vi-filter-stack">
                  <div className="relative">
                    <Search className="kc-vi-search-icon" aria-hidden="true" />
                    <input
                      id="vi-image-search"
                      type="search"
                      value={imageSearch}
                      onChange={(event) => setImageSearch(event.target.value)}
                      placeholder="Filter by recipe, reference or status..."
                      aria-label="Filter image inventory"
                      className="kc-vi-search"
                    />
                  </div>
                </div>
                <div className="kc-vi-image-list">
                  {filteredImageEntries.length === 0 ? (
                    <p className="kc-vi-empty">
                      {imageInventory.loading
                        ? 'Checking image references...'
                        : 'No recipes match this image filter.'}
                    </p>
                  ) : (
                    filteredImageEntries.map((entry) => {
                      const isSelected = selectedRecipeId === entry.recipe.id;
                      return (
                        <button
                          key={entry.recipe.id}
                          id={`vi-image-recipe-${entry.recipe.id}`}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setSelectedRecipeId(entry.recipe.id)}
                          className="kc-vi-image-row"
                          data-image-category={entry.category}
                        >
                          <span className="kc-vi-image-row-copy">
                            <span className="kc-vi-image-row-title font-serif">{entry.recipe.title}</span>
                            <span className="kc-vi-image-ref">{imageRefText(entry.recipe)}</span>
                            {entry.health.reason && (
                              <span className="kc-vi-image-row-reason">{entry.health.reason}</span>
                            )}
                          </span>
                          <span className="kc-vi-image-row-side">
                            <span className={`kc-vi-badge kc-vi-image-badge--${entry.category}`}>
                              {imageHealthDetailLabel(entry.health.kind)}
                            </span>
                            <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="kc-vi-panel kc-vi-image-detail" data-testid="vi-image-detail">
                {selectedRecipe ? (
                  <>
                    <div className="kc-vi-detail-head">
                      <div className="min-w-0">
                        <p className="kc-vi-eyebrow">Selected recipe image</p>
                        <h3 className="kc-vi-detail-title font-serif">{selectedRecipe.title}</h3>
                        <p className="kc-vi-queue-file">{selectedRecipe.fileName}</p>
                        <p className="kc-vi-image-detail-ref">
                          Reference: <span>{imageRefText(selectedRecipe)}</span>
                        </p>
                      </div>
                      <div className="kc-vi-detail-actions">
                        {selectedImageEntry && (
                          <span className={`kc-vi-badge kc-vi-image-badge--${selectedImageEntry.category}`}>
                            {imageHealthDetailLabel(selectedImageEntry.health.kind)}
                          </span>
                        )}
                        {onOpenRecipe && (
                          <button
                            type="button"
                            className="kc-vi-secondary-btn"
                            onClick={() => onOpenRecipe(selectedRecipe.id)}
                          >
                            <BookOpen className="h-4 w-4" aria-hidden="true" />
                            Open recipe
                          </button>
                        )}
                      </div>
                    </div>
                    {selectedImageEntry && (
                      <div className="kc-vi-image-detail-evidence">
                        <span className="kc-vi-shared-label">Assessment evidence</span>
                        <p>{selectedImageEntry.health.reason ?? 'No assessment note was returned.'}</p>
                      </div>
                    )}
                    <RecipeImageFindingView
                      health={displayedImageHealth}
                      canGenerate={canGenerateImage}
                      unavailableReason={imageRecoveryUnavailableReason}
                      recoveryState={imageRecoveryState}
                      busy={imageRecoveryBusy}
                      onGenerate={handleImageGenerate}
                      onConfirm={handleImageConfirm}
                      onSave={handleImageSave}
                      onRegenerate={handleImageRegenerate}
                      onCancel={handleImageCancel}
                      previewUrl={securePreviewUrl}
                    />
                  </>
                ) : (
                  <p className="kc-vi-empty">
                    Select a recipe from the image inventory to inspect its image reference and
                    recovery options.
                  </p>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

/**
 * Compatibility export used by legacy direct tests and any external caller that
 * still imports the historic modal symbol. In the application shell the real
 * route is `VaultIntelligenceWorkspace` rendered inside <main>; this wrapper
 * renders that same workspace inline when `isOpen` is true rather than a
 * separate fixed overlay modal.
 */
export function VaultIntelligenceModal({
  isOpen,
  ...workspaceProps
}: VaultIntelligenceModalProps) {
  if (!isOpen) return null;
  return <VaultIntelligenceWorkspace {...workspaceProps} />;
}
