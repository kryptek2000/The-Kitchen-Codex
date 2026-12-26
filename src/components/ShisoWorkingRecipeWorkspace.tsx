/**
 * UI-04 — visual working-recipe workspace (right-hand Culinary Studio).
 *
 * Default presentation is editorial and visual (large photography, title,
 * metadata, readable ingredients and method) — never a wall of textareas.
 * Editing remains available behind an explicit Edit control, and View full
 * recipe opens the complete method/notes. All state comes from the single
 * application-owned working-recipe record supplied by ShisoModal.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Clock,
  Edit3,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import type { GeneratedRecipeDraft } from '../schema/generatedRecipe';
import { normalizeGeneratedRecipeDraft } from '../schema/generatedRecipe';
import { parseEditedDraftLines } from '../utils/createForMe';
import {
  draftEditorFields,
  type ShisoWorkingRecipeImageState,
  type ShisoWorkingRecipeRecord,
} from '../application/shisoWorkingRecipe';
import { useVaultImage } from '../hooks/useVaultImage';
import { canonicalHttpUrl, resolveSafePreviewImageUrl } from '../utils/recipeImageSafety';

export interface ShisoWorkingRecipeWorkspaceProps {
  readonly record: ShisoWorkingRecipeRecord;
  readonly stagedImageState: ShisoWorkingRecipeImageState | null;
  readonly previewUrl: string | null;
  readonly imageBusy: boolean;
  readonly imageUnavailableReason?: string;
  readonly onConfirmImage: () => void;
  readonly onGenerateImage: () => void;
  readonly onRetryImage: () => void;
  readonly onCancelImage: () => void;
  readonly onSave: () => void;
  readonly onSaveWithoutImage: () => void;
  readonly onUndoRefinement: () => void;
  readonly onDiscard: () => void;
  readonly onDraftEdited: (draft: GeneratedRecipeDraft) => void;
  /** KCI-01: explicit authored ingredient-alternative selection. */
  readonly onSelectIngredientChoice?: (choiceIndex: number, optionIndex: number) => void;
  /** KCI-01: explicit owner acknowledgement of a reviewed incomplete import. */
  readonly onAcknowledgeImportReview?: () => void;
  readonly onGenerateSavedImage?: () => void;
  readonly savedImageUnavailableReason?: string;
  readonly saveAsNewRecipe?: boolean;
  readonly busy?: boolean;
  readonly onClose?: () => void;
  readonly collapsed?: boolean;
  readonly onToggleCollapse?: () => void;
}

const DISPLAY_FRACTIONS: ReadonlyArray<readonly [number, string]> = [
  [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'],
  [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'],
];

function formatAmount(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount) || amount <= 0) return '';
  const whole = Math.floor(amount + 1e-9);
  const remainder = amount - whole;
  if (remainder < 1e-9) return String(whole);
  let glyph: string | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const [value, candidate] of DISPLAY_FRACTIONS) {
    const delta = Math.abs(remainder - value);
    if (delta < distance) {
      distance = delta;
      glyph = candidate;
    }
  }
  if (glyph && distance <= 0.02) return `${whole ? `${whole}` : ''}${glyph}`;
  return String(Number(amount.toFixed(2)));
}

function imageStatusLabel(phase: string): string {
  switch (phase) {
    case 'confirming': return 'Awaiting confirmation';
    case 'preview': return 'Preview — not saved';
    case 'saving': return 'Saving';
    case 'saved': return 'Saved';
    case 'quoting': return 'Preparing quote';
    case 'generating': return 'Generating';
    default: return 'Ready';
  }
}

export function ShisoWorkingRecipeWorkspace({
  record,
  stagedImageState,
  previewUrl,
  imageBusy,
  imageUnavailableReason,
  onConfirmImage,
  onGenerateImage,
  onRetryImage,
  onCancelImage,
  onSave,
  onSaveWithoutImage,
  onUndoRefinement,
  onDiscard,
  onDraftEdited,
  onSelectIngredientChoice,
  onAcknowledgeImportReview,
  onGenerateSavedImage,
  savedImageUnavailableReason,
  saveAsNewRecipe = false,
  busy = false,
  onClose,
  collapsed = false,
  onToggleCollapse,
}: ShisoWorkingRecipeWorkspaceProps) {
  const draft = record.draft;
  const imported = record.imported ?? null;
  const savedImageUrl = useVaultImage(record.savedRecipe?.image, '');
  const [editing, setEditing] = useState(false);
  const [fullRecipe, setFullRecipe] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [title, setTitle] = useState(draft.title);
  const [description, setDescription] = useState(draft.description ?? '');
  const [servings, setServings] = useState(draft.servings === undefined ? '' : String(draft.servings));
  const [ingredients, setIngredients] = useState('');
  const [steps, setSteps] = useState('');
  const editRevisionRef = useRef<number>(-1);

  const loadEditor = (source: GeneratedRecipeDraft) => {
    const fields = draftEditorFields(source);
    setTitle(fields.title);
    setDescription(fields.description);
    setServings(imported ? (source.servings === undefined ? '' : String(source.servings)) : fields.servings);
    if (record.imported) {
      // Preserve exact source-authored ingredient lines and instruction text
      // instead of re-formatting them from parsed fields.
      setIngredients(record.imported.recipe.ingredients.map((ingredient) => ingredient.original).join('\n'));
      setSteps(record.imported.recipe.instructions.map((step) => step.text).join('\n'));
    } else {
      setIngredients(fields.ingredients);
      setSteps(fields.steps);
    }
    setEditError(null);
  };

  useEffect(() => {
    if (!editing) {
      loadEditor(draft);
      editRevisionRef.current = record.revision;
    }
  }, [draft, editing, record.revision, record.imported]);

  const beginEditing = () => {
    loadEditor(draft);
    editRevisionRef.current = record.revision;
    setEditing(true);
  };

  const commitEditor = (next: {
    title: string; description: string; servings: string; ingredients: string; steps: string;
  }): void => {
    setTitle(next.title);
    setDescription(next.description);
    setServings(next.servings);
    setIngredients(next.ingredients);
    setSteps(next.steps);
    try {
      const parsedServings = next.servings.trim() ? Number(next.servings) : draft.servings;
      if (parsedServings !== undefined && (!Number.isInteger(parsedServings) || parsedServings < 1 || parsedServings > 100)) {
        setEditError('Servings must be a whole number between 1 and 100.');
        return;
      }
      const candidate = normalizeGeneratedRecipeDraft({
        ...parseEditedDraftLines(draft, next.ingredients, next.steps),
        title: next.title.trim() || draft.title,
        ...(next.description.trim() ? { description: next.description.trim() } : { description: undefined }),
        ...(parsedServings !== undefined ? { servings: parsedServings } : {}),
      });
      setEditError(null);
      editRevisionRef.current = record.revision + 1;
      onDraftEdited(candidate);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : 'The recipe edit is not valid yet.');
    }
  };

  const isSaved = record.saveStatus === 'saved' && record.savedRecipe !== null;
  const pendingImage = stagedImageState;
  const showImagePanel = !isSaved && (pendingImage !== null || imageBusy);
  const hasStagedPreview = pendingImage?.phase === 'preview';
  const importedRecipe = imported?.recipe ?? null;
  const displayRecipe = record.savedRecipe ?? importedRecipe;
  const importedImageUrl = !isSaved && importedRecipe
    ? resolveSafePreviewImageUrl(importedRecipe.image)
    : null;
  const heroUrl = !isSaved
    ? previewUrl ?? importedImageUrl
    : savedImageUrl || null;
  const importIncomplete = Boolean(imported && imported.extractionStatus === 'incomplete');
  const importHasRequiredContent = Boolean(imported && (
    imported.recipe.instructions.length > 0
    && (imported.recipe.ingredients.length > 0 || imported.ingredientChoices.length > 0)
  ));
  const importReviewPending = importIncomplete && (
    !imported!.reviewAcknowledged || !importHasRequiredContent
  );
  const importChoicesPending = Boolean(imported
    && imported.ingredientChoices.some((_, index) => imported.selectedChoices[index] === undefined));
  const authorIdentity = imported?.authorIdentity ?? null;
  const importAuthorBlocked = Boolean(
    authorIdentity?.requested_author
    && authorIdentity.status !== 'verified_match'
    && authorIdentity.accepted_different !== true
  );
  const importBlocksSave = !isSaved && (importReviewPending || importChoicesPending || importAuthorBlocked);
  const importCanAcknowledge = Boolean(
    importIncomplete && imported && !imported.reviewAcknowledged && importHasRequiredContent
  );
  const importSourceUrl = displayRecipe
    ? canonicalHttpUrl(
        typeof displayRecipe.frontmatter?.['source_url'] === 'string'
          ? displayRecipe.frontmatter['source_url']
          : displayRecipe.source,
      )
    : null;
  const importSourceAttribution = displayRecipe?.source?.trim()
    || (typeof displayRecipe?.frontmatter?.['author'] === 'string' ? displayRecipe.frontmatter['author'].trim() : '')
    || '';
  const importAuthor = typeof displayRecipe?.frontmatter?.['author'] === 'string'
    && displayRecipe.frontmatter['author'].trim()
    ? displayRecipe.frontmatter['author'].trim()
    : (imported?.author?.trim() ?? imported?.authorEvidence?.[0]?.name?.trim() ?? '');
  const hasFinalImage = isSaved && Boolean(record.savedRecipe?.image);
  const imageRequestedPending = record.imageRequested && !pendingImage && !isSaved;
  const canEdit = !isSaved;
  const showSavedImageDock = isSaved && !hasFinalImage
    && (record.savedImageNote !== null || onGenerateSavedImage !== undefined);
  const showImageDock = !isSaved || showSavedImageDock;

  const ingredientCount = importedRecipe ? importedRecipe.ingredients.length : draft.ingredients.length;
  const stepCount = importedRecipe ? importedRecipe.instructions.length : draft.steps.length;

  return (
    <aside
      className={`kc-studio-panel${isSaved ? ' is-saved' : ''}${collapsed ? ' is-collapsed' : ''}`}
      data-testid="shiso-working-recipe-workspace"
      aria-label="Working recipe"
    >
      <header className="kc-studio-head">
        <div className="kc-studio-head-copy">
          <p className="kc-studio-eyebrow">
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            Working recipe
          </p>
          <p className="kc-studio-subtitle">
            {isSaved ? 'Saved in your Vault' : 'Unsaved draft · refine, image, or save deliberately'}
          </p>
        </div>
        <div className="kc-studio-head-actions">
          {record.taskRequestedDish && (
            <span data-testid="shiso-created-task" className="kc-studio-chip">
              {record.taskRequestedDish}
            </span>
          )}
          {isSaved ? (
            <span className="kc-studio-badge kc-studio-badge-saved">
              <Check className="h-3 w-3" aria-hidden="true" /> Saved
            </span>
          ) : (
            <span className="kc-studio-badge kc-studio-badge-unsaved">Unsaved</span>
          )}
          {onToggleCollapse && (
            <button
              type="button"
              className="kc-studio-icon-btn"
              onClick={onToggleCollapse}
              aria-label={collapsed ? 'Expand working recipe' : 'Collapse working recipe'}
              title={collapsed ? 'Expand working recipe' : 'Collapse working recipe'}
            >
              {collapsed ? <BookOpen className="h-4 w-4" /> : <X className="h-4 w-4" />}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="kc-studio-icon-btn"
              onClick={onClose}
              aria-label="Close SHISO workspace"
              title="Close"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {collapsed ? (
        <button type="button" className="kc-studio-collapsed-summary" onClick={onToggleCollapse}>
          <span className="kc-studio-eyebrow">Working recipe</span>
          <strong>{draft.title}</strong>
          <span>{isSaved ? 'Saved to Vault' : 'Unsaved draft'}</span>
        </button>
      ) : (
        <div className="kc-studio-scroll">
          <section
            data-testid={isSaved ? 'shiso-saved-recipe' : 'shiso-created-recipe-draft'}
            data-recipe-id={record.id}
            data-recipe-revision={record.revision}
            className="kc-studio-recipe"
          >
            <div className={`kc-studio-hero${heroUrl ? '' : ' is-empty'}`}>
              {heroUrl ? (
                <img
                  className="kc-studio-hero-img"
                  src={heroUrl}
                  alt={`${draft.title}${isSaved && hasFinalImage ? '' : pendingImage?.phase === 'preview' ? ' generated preview' : ''}`}
                  data-testid={!isSaved && pendingImage?.phase === 'preview' ? 'shiso-image-preview' : undefined}
                />
              ) : (
                <div className="kc-studio-hero-placeholder" aria-hidden="true">
                  <ImageIcon className="h-9 w-9" />
                  <span>{imageRequestedPending ? 'Preparing your image request…' : 'Photography appears here once generated.'}</span>
                </div>
              )}
              <div className="kc-studio-hero-overlay">
                <p className="kc-studio-kicker">
                  {isSaved ? 'The Kitchen Codex · Saved recipe' : 'The Kitchen Codex · Working recipe'}
                </p>
                <h2 className="kc-studio-title font-serif">{draft.title}</h2>
              </div>
            </div>

            {showImageDock && (
              <div className="kc-studio-image-dock" data-testid="shiso-image-dock">
                {!isSaved && showImagePanel && pendingImage && (
                  <section
                    data-testid="shiso-image-panel"
                    className="kc-studio-image-panel"
                    aria-label="Working recipe image"
                  >
                    <div className="kc-studio-image-head">
                      <p className="kc-studio-image-title">
                        <ImageIcon className="h-4 w-4" aria-hidden="true" /> Recipe image
                      </p>
                      <span className="kc-studio-image-state">{imageStatusLabel(pendingImage.phase)}</span>
                    </div>
                    <p className="kc-studio-image-copy">
                      {draft.title} · {pendingImage.phase === 'preview'
                        ? 'Nothing is written to the Vault until you choose Save to Vault.'
                        : pendingImage.phase === 'confirming'
                          ? 'Review the provider and cost, then confirm to generate one image. Nothing is saved yet.'
                          : pendingImage.phase === 'quoting' || pendingImage.phase === 'generating'
                            ? 'Preparing your image. Your working recipe is unchanged.'
                            : 'The image request did not complete. Your recipe is intact.'}
                    </p>
                    {pendingImage.phase === 'confirming' && pendingImage.quote && (
                      <div className="kc-studio-quote">
                        <p><span>Provider:</span> {pendingImage.quote.provider.name} · {pendingImage.quote.model}</p>
                        <p><span>Cost:</span> {pendingImage.quote.costLabel}</p>
                        <p className="kc-studio-quote-warn">This paid/variable generation needs your explicit confirmation. One confirmation permits one provider call.</p>
                      </div>
                    )}
                    {pendingImage.phase === 'preview' && previewUrl === null && (
                      <p className="kc-studio-image-copy">Loading the authenticated preview…</p>
                    )}
                    <div className="kc-studio-row">
                      {pendingImage.phase === 'confirming' && (
                        <button
                          type="button"
                          data-testid="shiso-image-confirm"
                          disabled={imageBusy}
                          onClick={onConfirmImage}
                          className="kc-studio-btn kc-studio-btn-primary"
                        >
                          Confirm generation
                        </button>
                      )}
                      {pendingImage.phase === 'preview' && (
                        <button
                          type="button"
                          data-testid="shiso-image-regenerate"
                          disabled={imageBusy}
                          onClick={onRetryImage}
                          className="kc-studio-btn"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Regenerate
                        </button>
                      )}
                      {pendingImage.phase === 'idle' && (
                        <button
                          type="button"
                          data-testid="shiso-image-retry"
                          disabled={imageBusy}
                          onClick={onGenerateImage}
                          className="kc-studio-btn"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Try image again
                        </button>
                      )}
                      {pendingImage.phase !== 'saved' && pendingImage.phase !== 'saving' && (
                        <button
                          type="button"
                          data-testid="shiso-image-cancel"
                          disabled={pendingImage.phase === 'quoting' || pendingImage.phase === 'generating'}
                          onClick={onCancelImage}
                          className="kc-studio-btn kc-studio-btn-quiet"
                        >
                          Cancel image
                        </button>
                      )}
                    </div>
                    {pendingImage.message && (
                      <p
                        role="status"
                        className={`kc-studio-image-message${pendingImage.messageKind === 'error' ? ' is-error' : pendingImage.messageKind === 'success' ? ' is-success' : ''}`}
                      >
                        {pendingImage.message}
                      </p>
                    )}
                  </section>
                )}

                {!isSaved && record.imageRequested && !pendingImage && (
                  <p data-testid="shiso-created-image-pending" className="kc-studio-note">
                    Image requested. No image has been generated or saved yet — it will be staged here before you save the recipe.
                  </p>
                )}

                {!isSaved && record.imageRequested && !pendingImage && imageUnavailableReason && (
                  <p className="kc-studio-note kc-studio-note-warn">
                    {imageUnavailableReason} You can still save the complete recipe without an image.
                  </p>
                )}

                {!isSaved && !pendingImage && imageUnavailableReason === undefined && record.imageRequested && (
                  <div className="kc-studio-row">
                    <button type="button" className="kc-studio-btn" disabled={imageBusy} onClick={onGenerateImage} data-testid="shiso-recipe-generate-image">
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" /> Generate image
                    </button>
                  </div>
                )}

                {!isSaved && pendingImage === null && !record.imageRequested && !imageUnavailableReason && (
                  <div className="kc-studio-row kc-studio-row-subtle">
                    <button type="button" className="kc-studio-btn kc-studio-btn-quiet" disabled={imageBusy} onClick={onGenerateImage}>
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" /> Add a recipe image
                    </button>
                  </div>
                )}

                {isSaved && record.savedImageNote && !hasFinalImage && (
                  <p data-testid="shiso-saved-image-note" className="kc-studio-note kc-studio-note-warn">
                    {record.savedImageNote} Saving kept the complete recipe without an image; use the retry control to target this saved recipe.
                  </p>
                )}
                {isSaved && !hasFinalImage && onGenerateSavedImage && (
                  <div className="kc-studio-row">
                    <button
                      type="button"
                      className="kc-studio-btn"
                      data-testid="shiso-saved-generate-image"
                      onClick={onGenerateSavedImage}
                      disabled={Boolean(savedImageUnavailableReason)}
                      title={savedImageUnavailableReason}
                    >
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" /> Generate image for this saved recipe
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="kc-studio-body">
              {draft.description && <p className="kc-studio-description">{draft.description}</p>}

              {!isSaved && record.conversionReview !== null && (
                <section
                  data-testid="shiso-conversion-review"
                  className="kc-studio-note kc-studio-note-warn"
                  aria-label="Recipe conversion review"
                  role="status"
                >
                  <strong>Recipe conversion review</strong>
                  <p>{record.conversionReview.summary}</p>
                  {record.conversionReview.differences.length > 0 && (
                    <ul className="kc-studio-conversion-differences">
                      {record.conversionReview.differences.map((difference, index) => (
                        <li key={`${difference.kind}-${index}`}>{difference.summary}</li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              <div className="kc-studio-meta">
                {displayRecipe?.yieldLabel ? (
                  <span data-testid="shiso-import-yield"><Users className="h-3.5 w-3.5" aria-hidden="true" /> Yield: {displayRecipe.yieldLabel}</span>
                ) : draft.servings !== undefined ? (
                  <span><Users className="h-3.5 w-3.5" aria-hidden="true" /> Serves {draft.servings}</span>
                ) : null}
                {(draft.totalTime || draft.prepTime || draft.cookTime) && (
                  <span>
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    {draft.totalTime ?? [draft.prepTime, draft.cookTime].filter(Boolean).join(' · ')}
                  </span>
                )}
                {draft.cuisine && <span>{draft.cuisine}</span>}
                {draft.course && <span>{draft.course}</span>}
                {draft.difficulty && <span>{draft.difficulty}</span>}
                {record.imageRequested && !hasFinalImage && (
                  <span data-testid="shiso-created-image-requested" className="kc-studio-chip-accent">
                    <ImageIcon className="h-3 w-3" aria-hidden="true" /> Image requested
                  </span>
                )}
              </div>

              {imported !== null && (
                <section
                  data-testid="shiso-imported-provenance"
                  className="kc-studio-note kc-studio-note-quiet"
                  aria-label="Imported recipe source and review"
                >
                  <strong>Imported from the web</strong>
                  {record.revision > 1 && <p>{record.provenance.providerId !== 'recipe-grabber'
                    ? 'Adapted by SHISO. Attribution below applies to the original recipe.'
                    : 'Edited after import. Attribution below applies to the original recipe.'}</p>}
                  <p>
                    {importSourceAttribution
                      ? <>Source attribution: {importSourceAttribution}. </>
                      : <>Source attribution: not provided by the page. </>}
                    {importAuthor ? <>Author: {importAuthor}. </> : null}
                    {importSourceUrl ? (
                      <a href={importSourceUrl} target="_blank" rel="noreferrer noopener" data-testid="shiso-imported-source-link">
                        {importSourceUrl}
                      </a>
                    ) : null}
                  </p>
                  {authorIdentity?.requested_author && (
                    <p data-testid="shiso-import-author-identity">
                      {authorIdentity.status === 'verified_match'
                        ? `Author verified: source authorship (${authorIdentity.extracted_authors.join(', ') || importAuthor || 'extracted author'}) matches the requested author ${authorIdentity.requested_author}.`
                        : authorIdentity.accepted_different === true || authorIdentity.status === 'accepted_different'
                          ? `Different author explicitly accepted by owner: source authorship is ${authorIdentity.extracted_authors.join(', ') || 'not established'} (originally requested ${authorIdentity.requested_author}).`
                          : `Requested author ${authorIdentity.requested_author} is not verified against reliable source authorship. Saving is blocked.`}
                    </p>
                  )}
                  {imported.extractionStatus === 'incomplete' && (
                    <div data-testid="shiso-import-review" className="kc-studio-note kc-studio-note-warn" role="status">
                      <p>This import is incomplete and needs review before saving.</p>
                      {imported.extractionIssues.length > 0 && (
                        <ul>
                          {imported.extractionIssues.map((issue, index) => (
                            <li key={`${index}-${issue.slice(0, 24)}`}>{issue}</li>
                          ))}
                        </ul>
                      )}
                      <p>
                        {imported.reviewAcknowledged && importHasRequiredContent
                          ? 'Missing details marked reviewed. Review the recipe and save when ready.'
                          : importHasRequiredContent
                            ? 'Complete any missing details in Edit recipe, then explicitly mark the review complete before saving.'
                            : 'Complete the missing ingredients and instructions in Edit recipe before saving.'}
                      </p>
                      {importCanAcknowledge && !editing && (
                        <button
                          type="button"
                          data-testid="shiso-import-acknowledge-review"
                          className="kc-studio-btn"
                          disabled={busy}
                          onClick={onAcknowledgeImportReview}
                        >
                          Mark missing details reviewed
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}

              {imported !== null && imported.ingredientChoices.length > 0 && (
                <section
                  data-testid="shiso-imported-ingredient-choices"
                  className="kc-studio-note kc-studio-note-warn"
                  aria-label="Imported ingredient alternatives"
                >
                  <strong>Ingredient alternatives need your choice</strong>
                  <p>The source presents mutually exclusive options. Choose one option for each group before saving; nothing is combined automatically.</p>
                  {imported.ingredientChoices.map((choice, choiceIndex) => (
                    <fieldset key={`${choiceIndex}-${choice.label}`} data-testid={`shiso-import-choice-group-${choiceIndex}`}>
                      <legend>{choice.label}</legend>
                      {choice.options.map((option, optionIndex) => {
                        const selected = imported.selectedChoices[choiceIndex] === optionIndex;
                        return (
                          <label key={`${optionIndex}-${option.label}`} className="kc-studio-row">
                            <input
                              type="radio"
                              name={`shiso-import-choice-${record.id}-${choiceIndex}`}
                              checked={selected}
                              disabled={isSaved || busy}
                              data-testid={`shiso-import-choice-${choiceIndex}-${optionIndex}`}
                              onChange={() => onSelectIngredientChoice?.(choiceIndex, optionIndex)}
                            />
                            <span>
                              {option.label}
                              {option.ingredients.length > 0
                                ? ` — ${option.ingredients.map((ingredient) => ingredient.original).join('; ')}`
                                : ''}
                            </span>
                          </label>
                        );
                      })}
                    </fieldset>
                  ))}
                </section>
              )}

              {editing ? (
                <div className="kc-studio-editor" data-testid="shiso-recipe-editor">
                  <label className="kc-studio-field">
                    <span>Title</span>
                    <input
                      value={title}
                      maxLength={120}
                      onChange={(event) => commitEditor({ title: event.target.value, description, servings, ingredients, steps })}
                    />
                  </label>
                  <label className="kc-studio-field">
                    <span>Description</span>
                    <textarea
                      rows={2}
                      maxLength={600}
                      value={description}
                      onChange={(event) => commitEditor({ title, description: event.target.value, servings, ingredients, steps })}
                    />
                  </label>
                  <label className="kc-studio-field kc-studio-field-small">
                    <span>Servings</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      step={1}
                      value={servings}
                      onChange={(event) => commitEditor({ title, description, servings: event.target.value, ingredients, steps })}
                    />
                  </label>
                  <label className="kc-studio-field">
                    <span>Ingredients · one per line</span>
                    <textarea
                      rows={Math.min(12, Math.max(4, draft.ingredients.length))}
                      value={ingredients}
                      onChange={(event) => commitEditor({ title, description, servings, ingredients: event.target.value, steps })}
                    />
                  </label>
                  <label className="kc-studio-field">
                    <span>Instructions · one step per line</span>
                    <textarea
                      rows={Math.min(12, Math.max(4, draft.steps.length))}
                      value={steps}
                      onChange={(event) => commitEditor({ title, description, servings, ingredients, steps: event.target.value })}
                    />
                  </label>
                  {editError && <p role="alert" className="kc-studio-error">{editError}</p>}
                  <div className="kc-studio-row">
                    <button type="button" className="kc-studio-btn kc-studio-btn-primary" data-testid="shiso-recipe-edit-done" onClick={() => setEditing(false)}>
                      Done editing
                    </button>
                  </div>
                </div>
              ) : (
                <div className="kc-studio-columns">
                  <section aria-label="Ingredients" className="kc-studio-section">
                    <div className="kc-studio-section-head">
                      <h3>Ingredients</h3>
                      <span>{ingredientCount}</span>
                    </div>
                    {importedRecipe ? (
                      importedRecipe.ingredients.length > 0 ? (
                        <ul className="kc-studio-ingredients" data-testid="shiso-imported-ingredients">
                          {importedRecipe.ingredients.map((ingredient, index) => (
                            <li key={`${index}-${ingredient.original.slice(0, 24)}`}>
                              <span className="kc-studio-dot" aria-hidden="true" />
                              <span>{ingredient.original}</span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="kc-studio-note">No base ingredients were extracted; complete them in Edit recipe before saving.</p>
                      )
                    ) : (
                    <ul className="kc-studio-ingredients">
                      {draft.ingredients.map((ingredient, index) => {
                        const amount = formatAmount(ingredient.amount);
                        return (
                          <li key={`${index}-${ingredient.name}`}>
                            <span className="kc-studio-dot" aria-hidden="true" />
                            <span>
                              {amount && <strong>{amount}</strong>}
                              {amount && ingredient.unit ? ' ' : null}
                              {ingredient.unit && <strong>{ingredient.unit}</strong>}
                              {(amount || ingredient.unit) ? ' ' : null}
                              {ingredient.name}
                              {ingredient.optional && <em className="kc-studio-optional">Optional</em>}
                              {ingredient.preparation && <span className="kc-studio-prep">, {ingredient.preparation}</span>}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    )}
                  </section>
                  <section aria-label="Method" className="kc-studio-section">
                    <div className="kc-studio-section-head">
                      <h3>Method</h3>
                      <span>{stepCount} {stepCount === 1 ? 'step' : 'steps'}</span>
                    </div>
                    {importedRecipe ? (
                      importedRecipe.instructions.length > 0 ? (
                        <ol className="kc-studio-method" data-testid="shiso-imported-method">
                          {importedRecipe.instructions.map((step, index) => (
                            <li key={`${index}-${step.text.slice(0, 24)}`}>
                              <span className="kc-studio-step-n" aria-hidden="true">{index + 1}</span>
                              <span>
                                {step.text}
                                {step.timerMinutes !== undefined && step.timerMinutes !== null && (
                                  <span className="kc-studio-timer">◷ {step.timerMinutes} MIN</span>
                                )}
                              </span>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="kc-studio-note">No cooking instructions were extracted; complete them in Edit recipe before saving.</p>
                      )
                    ) : (
                    <ol className="kc-studio-method">
                      {draft.steps.map((step, index) => (
                        <li key={`${index}-${step.text.slice(0, 24)}`}>
                          <span className="kc-studio-step-n" aria-hidden="true">{index + 1}</span>
                          <span>
                            {step.text}
                            {step.timerMinutes !== undefined && step.timerMinutes !== null && (
                              <span className="kc-studio-timer">◷ {step.timerMinutes} MIN</span>
                            )}
                          </span>
                        </li>
                      ))}
                    </ol>
                    )}
                  </section>
                </div>
              )}

              {!editing && (importedRecipe?.notes || draft.notes) && (
                <div className="kc-studio-note kc-studio-note-quiet" data-testid="shiso-recipe-notes">
                  <strong>Cook's note</strong>
                  <p>{importedRecipe?.notes || draft.notes}</p>
                </div>
              )}

              {isSaved && (
                <div className="kc-studio-saved-state">
                  {record.saveMessage && (
                    <p role="status" data-testid="shiso-created-save-status" className="kc-studio-save-status">
                      <Check className="h-4 w-4" aria-hidden="true" /> {record.saveMessage}
                    </p>
                  )}
                  {record.savedRecipe?.image && (
                    <p className="kc-studio-save-path">Image saved to {record.savedRecipe.image}</p>
                  )}
                </div>
              )}

              {record.saveError && (
                <p role="alert" className="kc-studio-error">{record.saveError}</p>
              )}
              {!isSaved && record.saveMessage && (
                <p role="status" data-testid="shiso-created-save-status" className="kc-studio-save-status is-warning">
                  {record.saveMessage}
                </p>
              )}
            </div>
          </section>
        </div>
      )}

      {!collapsed && (
        <footer className="kc-studio-footer">
          {importBlocksSave && (
            <p data-testid="shiso-import-save-blocked" className="kc-studio-note kc-studio-note-warn" role="note">
              {importAuthorBlocked
                ? 'Reliable source authorship does not satisfy the requested author; this recipe cannot be saved as the requested result.'
                : importChoicesPending
                  ? 'Choose one option for each imported ingredient alternative before saving.'
                  : 'This imported recipe is incomplete and needs review before saving. Complete the missing details in Edit recipe.'}
            </p>
          )}
          <div className="kc-studio-row kc-studio-row-primary">
            {!isSaved ? (
              <>
                <button
                  type="button"
                  data-testid="shiso-created-save"
                  disabled={busy || record.saveStatus === 'saving' || imageBusy || importBlocksSave}
                  onClick={onSave}
                  className="kc-studio-save-btn"
                >
                  {record.saveStatus === 'saving' ? (
                    <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Saving…</>
                  ) : (
                    <><Save className="h-4 w-4" aria-hidden="true" /> {saveAsNewRecipe ? 'Save as New Recipe' : hasStagedPreview ? 'Save Recipe & Image to Vault' : 'Save to Vault'}</>
                  )}
                </button>
                {hasStagedPreview && (
                  <button
                    type="button"
                    data-testid="shiso-created-save-without-image"
                    disabled={busy || record.saveStatus === 'saving' || imageBusy || importBlocksSave}
                    onClick={onSaveWithoutImage}
                    className="kc-studio-btn kc-studio-btn-quiet"
                  >
                    Save without image
                  </button>
                )}
                <button
                  type="button"
                  data-testid="shiso-recipe-view-full"
                  onClick={() => setFullRecipe(true)}
                  className="kc-studio-btn"
                >
                  <BookOpen className="h-3.5 w-3.5" aria-hidden="true" /> View full recipe
                </button>
                {canEdit && !editing && (
                  <button
                    type="button"
                    data-testid="shiso-recipe-edit"
                    onClick={beginEditing}
                    className="kc-studio-btn"
                  >
                    <Edit3 className="h-3.5 w-3.5" aria-hidden="true" /> Edit recipe
                  </button>
                )}
                {!editing && record.prior && (
                  <button
                    type="button"
                    disabled={busy || record.saveStatus === 'saving'}
                    onClick={onUndoRefinement}
                    className="kc-studio-btn kc-studio-btn-quiet"
                  >
                    <Undo2 className="h-3.5 w-3.5" aria-hidden="true" /> Undo refinement
                  </button>
                )}
                {!editing && (
                  <button
                    type="button"
                    disabled={busy || record.saveStatus === 'saving'}
                    onClick={onDiscard}
                    className="kc-studio-btn kc-studio-btn-quiet"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Discard draft
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                data-testid="shiso-recipe-view-full"
                onClick={() => setFullRecipe(true)}
                className="kc-studio-btn"
              >
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" /> View full recipe
              </button>
            )}
          </div>
        </footer>
      )}

      {fullRecipe && (
        <div className="kc-studio-full-overlay" role="dialog" aria-modal="true" aria-label={`${draft.title} full recipe`} data-testid="shiso-full-recipe">
          <div className="kc-studio-full-card">
            <header className="kc-studio-full-head">
              <div>
                <p className="kc-studio-kicker">The Kitchen Codex · Full recipe</p>
                <h2 className="font-serif">{draft.title}</h2>
              </div>
              <button type="button" className="kc-studio-icon-btn" onClick={() => setFullRecipe(false)} aria-label="Close full recipe">
                <X className="h-4 w-4" />
              </button>
            </header>
            <div className="kc-studio-full-body">
              {draft.description && <p className="kc-studio-description">{draft.description}</p>}
              <div className="kc-studio-meta">
                {displayRecipe?.yieldLabel
                  ? <span>Yield: {displayRecipe.yieldLabel}</span>
                  : draft.servings !== undefined && <span>Serves {draft.servings}</span>}
                {draft.prepTime && <span>Prep {draft.prepTime}</span>}
                {draft.cookTime && <span>Cook {draft.cookTime}</span>}
                {draft.totalTime && <span>Total {draft.totalTime}</span>}
                {draft.cuisine && <span>{draft.cuisine}</span>}
                {draft.course && <span>{draft.course}</span>}
                {draft.difficulty && <span>{draft.difficulty}</span>}
              </div>
              <section>
                <h3>Ingredients</h3>
                <ul className="kc-studio-ingredients">
                  {importedRecipe ? importedRecipe.ingredients.map((ingredient, index) => (
                    <li key={index}>
                      <span className="kc-studio-dot" aria-hidden="true" />
                      <span>{ingredient.original}</span>
                    </li>
                  )) : draft.ingredients.map((ingredient, index) => {
                    const amount = formatAmount(ingredient.amount);
                    return (
                      <li key={index}>
                        <span className="kc-studio-dot" aria-hidden="true" />
                        <span>
                          {[amount, ingredient.unit, ingredient.name].filter(Boolean).join(' ')}
                          {ingredient.optional ? ' (optional)' : ''}
                          {ingredient.preparation ? `, ${ingredient.preparation}` : ''}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
              <section>
                <h3>Method</h3>
                <ol className="kc-studio-method">
                  {importedRecipe ? importedRecipe.instructions.map((step, index) => (
                    <li key={index}>
                      <span className="kc-studio-step-n" aria-hidden="true">{index + 1}</span>
                      <span>{step.text}</span>
                    </li>
                  )) : draft.steps.map((step, index) => (
                    <li key={index}>
                      <span className="kc-studio-step-n" aria-hidden="true">{index + 1}</span>
                      <span>{step.text}</span>
                    </li>
                  ))}
                </ol>
              </section>
              {(importedRecipe?.notes || draft.notes) && (
                <section className="kc-studio-note kc-studio-note-quiet">
                  <strong>Cook's note</strong>
                  <p>{importedRecipe?.notes || draft.notes}</p>
                </section>
              )}
              {draft.tags && draft.tags.length > 0 && (
                <div className="kc-studio-meta">{draft.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
