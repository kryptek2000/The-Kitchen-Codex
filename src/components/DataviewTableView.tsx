import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Clock,
  Flame,
  ImageOff,
  Play,
  Search,
  SearchX,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Table2,
  Users,
  X,
} from 'lucide-react';
import type { FilterState, ObsidianRecipe } from '../types';
import { getRecipeImage, LOCAL_RECIPE_IMAGE_PLACEHOLDER } from '../utils/imageHelper';
import { useVaultImage } from '../hooks/useVaultImage';
import { useVaultAssetScope } from '../hooks/VaultAssetScopeContext';
import {
  resolveSafePreviewImageReference,
  resolveSafePreviewImageUrl,
} from '../utils/recipeImageSafety';
import { visibleRecipeTags } from '../utils/recipePresentation';
import {
  recipeCookSortMinutes,
  recipeIndexText,
  recipePrepSortMinutes,
  recipeRatingProvenanceLabel,
  recipeRatingSortValue,
  recipeYieldDisplay,
  sortRecipeIndexRecipes,
  type RecipeIndexSortDirection,
  type RecipeIndexSortField,
} from '../utils/recipeIndex';

interface DataviewTableViewProps {
  recipes: ObsidianRecipe[];
  /** Total collection size before the shared search/filter authority narrows it. */
  totalRecipeCount?: number;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  filters?: FilterState;
  onFiltersChange?: React.Dispatch<React.SetStateAction<FilterState>>;
  onResetFilters?: () => void;
  activeFilterCount?: number;
  isFilterOpen?: boolean;
  onToggleFilterDrawer?: () => void;
  onSelectRecipe: (recipe: ObsidianRecipe) => void;
  onStartCooking: (recipe: ObsidianRecipe) => void;
}

const SORT_COLUMNS: ReadonlyArray<{
  field: RecipeIndexSortField;
  label: string;
  className: string;
}> = [
  { field: 'title', label: 'Recipe', className: 'kc-ri-col-title' },
  { field: 'cuisine', label: 'Cuisine', className: 'kc-ri-col-cuisine' },
  { field: 'category', label: 'Category', className: 'kc-ri-col-category' },
  { field: 'prepTime', label: 'Prep', className: 'kc-ri-col-time' },
  { field: 'cookTime', label: 'Cook', className: 'kc-ri-col-time' },
  { field: 'yield', label: 'Yield', className: 'kc-ri-col-yield' },
  { field: 'rating', label: 'Rating', className: 'kc-ri-col-rating' },
];

const MOBILE_SORT_LABELS: Readonly<Record<RecipeIndexSortField, string>> = {
  title: 'Recipe title',
  cuisine: 'Cuisine',
  category: 'Category',
  prepTime: 'Prep time',
  cookTime: 'Cook time',
  yield: 'Yield',
  rating: 'Rating',
};

type FilterChipKey = 'tag' | 'cuisine' | 'category' | 'difficulty' | 'maxCookTime' | 'onlyFavorites';

interface ActiveFilterChip {
  key: FilterChipKey;
  label: string;
}

function activeFilterChips(filters: FilterState | undefined): ActiveFilterChip[] {
  if (!filters) return [];
  const chips: ActiveFilterChip[] = [];
  if (filters.tag) chips.push({ key: 'tag', label: `Tag: #${filters.tag}` });
  if (filters.cuisine) chips.push({ key: 'cuisine', label: `Cuisine: ${filters.cuisine}` });
  if (filters.category) chips.push({ key: 'category', label: `Category: ${filters.category}` });
  if (filters.difficulty) chips.push({ key: 'difficulty', label: `Difficulty: ${filters.difficulty}` });
  if (filters.maxCookTime) {
    chips.push({
      key: 'maxCookTime',
      label: `Max cook time: ≤ ${filters.maxCookTime} mins`,
    });
  }
  if (filters.onlyFavorites) chips.push({ key: 'onlyFavorites', label: 'Favorites only' });
  return chips;
}

function RecipeIndexThumbnail({ recipe }: { recipe: ObsidianRecipe }) {
  const assetScope = useVaultAssetScope();
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    setImageFailed(false);
  }, [recipe.id, recipe.image]);

  const safeReference = resolveSafePreviewImageReference(recipe.image, assetScope);
  const fallbackImage = getRecipeImage(recipe, assetScope);
  const resolvedImage = useVaultImage(safeReference, fallbackImage);
  const safeImageUrl = resolveSafePreviewImageUrl(resolvedImage, assetScope);
  const showPhoto =
    !imageFailed &&
    Boolean(safeImageUrl) &&
    safeImageUrl !== LOCAL_RECIPE_IMAGE_PLACEHOLDER;

  return (
    <div className="kc-ri-thumb">
      {showPhoto ? (
        <img
          src={safeImageUrl as string}
          alt={recipe.title}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setImageFailed(true)}
          className="kc-ri-thumb-image"
        />
      ) : (
        <div
          className="kc-ri-thumb-placeholder"
          role="img"
          aria-label={`No photograph for ${recipe.title}`}
        >
          <ImageOff className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
        </div>
      )}
    </div>
  );
}

function RecipeIndexRating({ recipe }: { recipe: ObsidianRecipe }) {
  const ratingValue = recipeRatingSortValue(recipe);
  const provenance = recipeRatingProvenanceLabel(recipe);
  if (ratingValue === null) {
    return (
      <span className="kc-ri-rating kc-ri-rating--unrated">
        <Star className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
        <span>Not rated</span>
      </span>
    );
  }
  const filledStars = Math.max(0, Math.min(5, Math.round(ratingValue)));
  return (
    <span
      className="kc-ri-rating"
      aria-label={`${provenance ?? 'Your rating'}: ${ratingValue} out of 5`}
    >
      <span className="kc-ri-rating-stars" aria-hidden="true">
        {Array.from({ length: 5 }).map((_, index) => (
          <Star
            key={index}
            className={`kc-ri-star ${index < filledStars ? 'kc-ri-star--on' : ''}`}
            strokeWidth={1.75}
          />
        ))}
      </span>
      <span className="kc-ri-rating-meta">
        <span className="kc-ri-rating-score">{ratingValue}/5</span>
        {provenance ? <span className="kc-ri-rating-source">{provenance}</span> : null}
      </span>
    </span>
  );
}

function RecipeIndexDuration({
  value,
  parsedMinutes,
}: {
  value: string | undefined;
  parsedMinutes: number | null;
}) {
  const display = recipeIndexText(value);
  if (!display) {
    return (
      <span className="kc-ri-missing" title="Not recorded">
        —
      </span>
    );
  }
  return (
    <span title={parsedMinutes === null ? 'Not recognized as a numeric duration' : undefined}>
      {display}
    </span>
  );
}

export function DataviewTableView({
  recipes,
  totalRecipeCount,
  searchQuery = '',
  onSearchQueryChange,
  filters,
  onFiltersChange,
  onResetFilters,
  activeFilterCount,
  isFilterOpen = false,
  onToggleFilterDrawer,
  onSelectRecipe,
  onStartCooking,
}: DataviewTableViewProps) {
  const [sortField, setSortField] = useState<RecipeIndexSortField>('title');
  const [sortOrder, setSortOrder] = useState<RecipeIndexSortDirection>('asc');

  const handleSort = (field: RecipeIndexSortField) => {
    if (sortField === field) {
      setSortOrder((previous) => (previous === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortField(field);
    setSortOrder('asc');
  };

  const sortedRecipes = useMemo(
    () => sortRecipeIndexRecipes(recipes, sortField, sortOrder),
    [recipes, sortField, sortOrder],
  );

  const chips = useMemo(() => activeFilterChips(filters), [filters]);
  const filterCount = activeFilterCount ?? chips.length;
  const totalCount = totalRecipeCount ?? recipes.length;
  const trimmedQuery = searchQuery.trim();
  const hasActiveSearch = trimmedQuery.length > 0;
  const hasActiveFilters = filterCount > 0;
  const isFiltered = hasActiveSearch || hasActiveFilters || recipes.length !== totalCount;
  const recipeNoun = totalCount === 1 ? 'recipe' : 'recipes';
  const countLabel = isFiltered
    ? `Showing ${recipes.length} of ${totalCount} ${recipeNoun}`
    : `${totalCount} ${recipeNoun}`;

  const removeFilter = (key: FilterChipKey) => {
    if (!onFiltersChange) return;
    onFiltersChange((previous) => {
      switch (key) {
        case 'tag':
          return { ...previous, tag: null };
        case 'cuisine':
          return { ...previous, cuisine: null };
        case 'category':
          return { ...previous, category: null };
        case 'difficulty':
          return { ...previous, difficulty: null };
        case 'maxCookTime':
          return { ...previous, maxCookTime: null };
        case 'onlyFavorites':
          return { ...previous, onlyFavorites: false };
      }
    });
  };

  const clearSearchAndFilters = () => {
    onSearchQueryChange?.('');
    if (onResetFilters) {
      onResetFilters();
      return;
    }
    if (!onFiltersChange) return;
    onFiltersChange((previous) => ({
      ...previous,
      tag: null,
      category: null,
      cuisine: null,
      difficulty: null,
      maxCookTime: null,
      minRating: null,
      onlyFavorites: false,
    }));
  };

  const ariaSortFor = (
    field: RecipeIndexSortField,
  ): 'ascending' | 'descending' | 'none' => {
    if (sortField !== field) return 'none';
    return sortOrder === 'asc' ? 'ascending' : 'descending';
  };

  const showActiveFilters = hasActiveSearch || chips.length > 0;

  return (
    <div
      id="obsidian-dataview-table-view"
      data-testid="recipe-index"
      className="kc-ri-workspace mx-auto w-full max-w-7xl"
    >
      <header className="kc-ri-hero">
        <div className="kc-ri-hero-copy">
          <p className="kc-ri-eyebrow">The Kitchen Codex · Signature Edition</p>
          <h1 className="kc-ri-title font-serif">Recipe Index</h1>
          <p className="kc-ri-deck">
            Search, sort and browse the same cookbook in a compact editorial index. Open any
            recipe note or step straight into Cooking Mode; nothing here changes your Vault.
          </p>
        </div>
        <div className="kc-ri-hero-actions">
          <div className="kc-ri-readonly-note" role="note">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <strong>Read-only browsing.</strong> The index reads the active collection and never
              rewrites notes or metadata.
            </span>
          </div>
          <div
            id="recipe-index-count"
            className="kc-ri-count"
            role="status"
            aria-live="polite"
          >
            <Table2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>{countLabel}</span>
          </div>
        </div>
      </header>

      <section className="kc-ri-toolbar" aria-label="Recipe Index search and filters">
        <div className="kc-ri-search">
          <Search className="kc-ri-search-icon h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          <input
            id="recipe-index-search-input"
            type="text"
            inputMode="search"
            value={searchQuery}
            onChange={(event) => onSearchQueryChange?.(event.target.value)}
            placeholder="Search recipes, tags, ingredients, notes…"
            aria-label="Search recipes"
            className="kc-ri-search-input"
            autoComplete="off"
          />
          {hasActiveSearch ? (
            <button
              id="recipe-index-clear-search"
              type="button"
              onClick={() => onSearchQueryChange?.('')}
              aria-label="Clear search"
              className="kc-ri-search-clear"
            >
              <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="kc-ri-toolbar-actions">
          <button
            id="recipe-index-toggle-filters-btn"
            type="button"
            onClick={onToggleFilterDrawer}
            disabled={!onToggleFilterDrawer}
            aria-expanded={isFilterOpen}
            aria-controls="recipe-filter-drawer"
            className="kc-ri-filter-btn"
          >
            <SlidersHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>Filters</span>
            {filterCount > 0 ? (
              <span
                className="kc-ri-filter-count"
                aria-label={`${filterCount} active ${filterCount === 1 ? 'filter' : 'filters'}`}
              >
                {filterCount}
              </span>
            ) : null}
          </button>
        </div>

        <div className="kc-ri-mobile-sort">
          <label htmlFor="recipe-index-sort-select" className="kc-ri-mobile-sort-label">
            Sort by
          </label>
          <select
            id="recipe-index-sort-select"
            value={sortField}
            onChange={(event) => {
              setSortField(event.target.value as RecipeIndexSortField);
              setSortOrder('asc');
            }}
            aria-label="Sort recipes by"
            className="kc-ri-select"
          >
            {SORT_COLUMNS.map((column) => (
              <option key={column.field} value={column.field}>
                {MOBILE_SORT_LABELS[column.field]}
              </option>
            ))}
          </select>
          <button
            id="recipe-index-sort-direction"
            type="button"
            onClick={() => setSortOrder((previous) => (previous === 'asc' ? 'desc' : 'asc'))}
            aria-label={`Sort direction: ${sortOrder === 'asc' ? 'ascending' : 'descending'}`}
            className="kc-ri-sort-direction-btn"
          >
            {sortOrder === 'asc' ? (
              <ArrowUp className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <ArrowDown className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{sortOrder === 'asc' ? 'Ascending' : 'Descending'}</span>
          </button>
        </div>
      </section>

      {showActiveFilters ? (
        <section
          id="recipe-index-active-filters"
          className="kc-ri-active-filters"
          aria-label="Active search and filters"
          data-testid="recipe-index-active-filters"
        >
          <div className="kc-ri-active-head">
            <span className="kc-ri-active-title">Active filters</span>
            <button
              id="recipe-index-clear-all"
              type="button"
              onClick={clearSearchAndFilters}
              className="kc-ri-clear-all-btn"
            >
              Clear search &amp; filters
            </button>
          </div>
          <div className="kc-ri-chips">
            {hasActiveSearch ? (
              <span className="kc-ri-chip">
                <span>Search: {trimmedQuery}</span>
                <button
                  type="button"
                  onClick={() => onSearchQueryChange?.('')}
                  aria-label="Remove search filter"
                  className="kc-ri-chip-remove"
                >
                  <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
                </button>
              </span>
            ) : null}
            {chips.map((chip) => (
              <span className="kc-ri-chip" key={chip.key}>
                <span>{chip.label}</span>
                <button
                  type="button"
                  onClick={() => removeFilter(chip.key)}
                  aria-label={`Remove ${chip.label} filter`}
                  className="kc-ri-chip-remove"
                >
                  <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        </section>
      ) : null}

      <section className="kc-ri-panel" aria-labelledby="recipe-index-table-heading">
        <div className="kc-ri-panel-head">
          <div>
            <p className="kc-ri-panel-eyebrow">The collection</p>
            <h2 id="recipe-index-table-heading" className="kc-ri-panel-title font-serif">
              Cookbook index
            </h2>
          </div>
          <p className="kc-ri-panel-sub">
            Sort with the column headings. Missing or unrecognized values stay honest and sort
            after recorded values.
          </p>
        </div>

        {sortedRecipes.length === 0 ? (
          <div className="kc-ri-empty" role="status">
            <SearchX className="h-6 w-6" strokeWidth={1.5} aria-hidden="true" />
            <h3 className="kc-ri-empty-title font-serif">
              {isFiltered ? 'No recipes match the current search and filters' : 'No recipes in this Vault yet'}
            </h3>
            <p className="kc-ri-empty-copy">
              {isFiltered
                ? 'Clear the search or remove an active filter to return to the full cookbook index.'
                : 'Add a recipe note to your Vault and it will appear here.'}
            </p>
            {isFiltered ? (
              <button
                id="recipe-index-empty-clear"
                type="button"
                onClick={clearSearchAndFilters}
                className="kc-ri-clear-all-btn"
              >
                Clear search &amp; filters
              </button>
            ) : null}
          </div>
        ) : (
          <div className="kc-ri-table-scroll">
            <table className="kc-ri-table" aria-label="Recipe Index table">
              <thead>
                <tr>
                  {SORT_COLUMNS.map((column) => (
                    <th
                      key={column.field}
                      scope="col"
                      data-sort-field={column.field}
                      aria-sort={ariaSortFor(column.field)}
                      className={`kc-ri-th ${column.className}`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort(column.field)}
                        aria-label={`Sort by ${column.label}`}
                        title={`Sort by ${column.label}`}
                        className={`kc-ri-sort-btn ${
                          sortField === column.field ? 'kc-ri-sort-btn--active' : ''
                        }`}
                      >
                        <span>{column.label}</span>
                        {sortField === column.field ? (
                          sortOrder === 'asc' ? (
                            <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </button>
                    </th>
                  ))}
                  <th scope="col" className="kc-ri-th kc-ri-col-tags">
                    Tags
                  </th>
                  <th scope="col" className="kc-ri-th kc-ri-col-actions">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRecipes.map((recipe) => {
                  const { tags, remaining } = visibleRecipeTags(recipe.tags, 2);
                  const cuisine = recipeIndexText(recipe.cuisine);
                  const category = recipeIndexText(recipe.category);
                  const prepDisplay = recipeIndexText(recipe.prepTime);
                  const cookDisplay = recipeIndexText(recipe.cookTime);
                  const prepMinutes = recipePrepSortMinutes(recipe);
                  const cookMinutes = recipeCookSortMinutes(recipe);
                  const yieldDisplay = recipeYieldDisplay(recipe);
                  return (
                    <tr
                      key={recipe.id}
                      id={`dataview-row-${recipe.id}`}
                      onClick={() => onSelectRecipe(recipe)}
                      className="kc-ri-row"
                    >
                      <td className="kc-ri-td kc-ri-cell-title" data-label="Recipe">
                        <div className="kc-ri-title-wrap">
                          <RecipeIndexThumbnail recipe={recipe} />
                          <div className="kc-ri-title-copy">
                            <button
                              id={`dataview-open-btn-${recipe.id}`}
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                onSelectRecipe(recipe);
                              }}
                              aria-label={`Open recipe: ${recipe.title}`}
                              className="kc-ri-title-btn"
                            >
                              {recipe.title}
                            </button>
                            {recipe.isBuiltIn ? (
                              <span className="kc-ri-built-in">Starter recipe</span>
                            ) : null}
                          </div>
                        </div>
                      </td>

                      <td className="kc-ri-td kc-ri-cell-text" data-label="Cuisine">
                        {cuisine ?? (
                          <span className="kc-ri-missing" title="Not recorded">
                            —
                          </span>
                        )}
                      </td>

                      <td className="kc-ri-td kc-ri-cell-text" data-label="Category">
                        {category ?? (
                          <span className="kc-ri-missing" title="Not recorded">
                            —
                          </span>
                        )}
                      </td>

                      <td className="kc-ri-td kc-ri-cell-time" data-label="Prep">
                        <Clock className="kc-ri-cell-icon h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <RecipeIndexDuration
                          value={prepDisplay ?? undefined}
                          parsedMinutes={prepMinutes}
                        />
                      </td>

                      <td className="kc-ri-td kc-ri-cell-time" data-label="Cook">
                        <Flame className="kc-ri-cell-icon h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <RecipeIndexDuration
                          value={cookDisplay ?? undefined}
                          parsedMinutes={cookMinutes}
                        />
                      </td>

                      <td className="kc-ri-td kc-ri-cell-yield" data-label="Yield">
                        <Users className="kc-ri-cell-icon h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                        {yieldDisplay === '—' ? (
                          <span className="kc-ri-missing" title="Not recorded">
                            —
                          </span>
                        ) : (
                          <span>{yieldDisplay}</span>
                        )}
                      </td>

                      <td className="kc-ri-td kc-ri-cell-rating" data-label="Rating">
                        <RecipeIndexRating recipe={recipe} />
                      </td>

                      <td className="kc-ri-td kc-ri-cell-tags" data-label="Tags">
                        {tags.length > 0 ? (
                          <div className="kc-ri-tags">
                            {tags.map((tag) => (
                              <span key={tag} className="kc-ri-tag">
                                #{tag}
                              </span>
                            ))}
                            {remaining > 0 ? (
                              <span className="kc-ri-tag-more">+{remaining}</span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="kc-ri-missing" title="No tags recorded">
                            —
                          </span>
                        )}
                      </td>

                      <td
                        className="kc-ri-td kc-ri-cell-actions"
                        data-label="Actions"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <button
                          id={`dataview-cook-btn-${recipe.id}`}
                          type="button"
                          onClick={() => onStartCooking(recipe)}
                          aria-label={`Cook ${recipe.title} in Cooking Mode`}
                          className="kc-ri-cook-btn"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.75} aria-hidden="true" />
                          <span>Cook</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <details className="kc-ri-compat">
        <summary>Dataview compatibility</summary>
        <p>
          Recipe Index is a read-only view of the active Vault&apos;s recipe notes and their
          existing metadata. It does not run a Dataview query language; existing Dataview fields
          remain untouched in your notes.
        </p>
      </details>
    </div>
  );
}
