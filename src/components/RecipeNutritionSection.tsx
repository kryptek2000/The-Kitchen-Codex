import React from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import type { ObsidianRecipe, RecipeNutrition } from '../types';
import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import { RecipeNutritionCard } from './RecipeNutritionCard';
import {
  AdvancedNutritionCard,
  type AdvancedNutritionAiEstimateHandler,
  type AdvancedNutritionNutrientEstimateHandler,
  type AdvancedNutritionRecipeContextReviewHandler,
  type AdvancedNutritionAiResolveHandler,
  type AdvancedNutritionCookingAdjustmentHandler,
  type AdvancedNutritionResearchHandler,
  type AdvancedNutritionBrandedLookupHandler,
  type AdvancedNutritionApplyHandler,
  type AdvancedNutritionBundleUiStatus,
  type AdvancedNutritionAiAvailability,
} from './AdvancedNutritionCard';
import type { AdvancedNutritionSession } from '../core/nutritionV2/phase4';
import { advancedPartialNutrients, deriveAdvancedCompactNutrition, type NutritionPresentation } from '../core/nutritionV2/phase5c';

interface RecipeNutritionSectionProps {
  recipe: ObsidianRecipe;
  /** Precomputed pure precedence (shared with the recipe header calories). */
  presentation: NutritionPresentation;
  servings?: number;
  network: NetworkAdapter;
  /** Built-in Signature originals are read-only; no calculation or save action. */
  readOnly?: boolean;
  onUpdateNutrition?: (nutrition: RecipeNutrition) => Promise<boolean | void> | void;
  advancedNutritionSession?: AdvancedNutritionSession | null;
  advancedNutritionBundleStatus?: AdvancedNutritionBundleUiStatus;
  onLoadAdvancedNutritionBundle?: () => void;
  /** AI-5C bounded AI presentation state; passed straight through to the card. */
  advancedNutritionAiAvailability?: AdvancedNutritionAiAvailability;
  onApplyAdvancedNutrition?: AdvancedNutritionApplyHandler;
  nutritionAuthority?: {
    readonly enabled: boolean;
    readonly available: boolean;
    readonly recipeIdentity?: string;
    readonly vaultScope?: string;
    readonly onChange: (enabled: boolean) => Promise<void> | void;
  };
  /** Optional AI-assisted USDA resolution port (injected by the shell). */
  onResolveAdvancedNutritionAi?: AdvancedNutritionAiResolveHandler;
  /** Optional AI-FIRST Generate resolution port (injected by the shell). */
  onResolveAdvancedNutritionAiFirst?: AdvancedNutritionAiResolveHandler;
  /** Optional ASA-06 cooking-adjustment evaluation port. */
  onEvaluateAdvancedNutritionCooking?: AdvancedNutritionCookingAdjustmentHandler;
  /** Optional external nutrition research port (injected by the shell). */
  onResearchAdvancedNutritionAi?: AdvancedNutritionResearchHandler;
  /** Optional explicit USDA Branded Foods lookup port (injected by the shell). */
  onSearchBrandedFoods?: AdvancedNutritionBrandedLookupHandler;
  /**
   * Optional AI-3 bounded mass-estimate port (injected by the shell).
   * Injection-only: this component never parses, hashes, calls a provider or
   * dispatches an estimate selection.
   */
  onEstimateMassesWithAi?: AdvancedNutritionAiEstimateHandler;
  onEstimateNutrientsWithAi?: AdvancedNutritionNutrientEstimateHandler;
  /**
   * Optional AI-4D2 recipe-context REVIEW port (injected by the shell).
   * Injection-only: this component never calls a provider, never accepts anything
   * on the user's behalf, and never touches nutrition state.
   */
  onReviewRecipeContextWithAi?: AdvancedNutritionRecipeContextReviewHandler;
}

/**
 * The consolidated Nutrition surface.
 *
 * TWO SEPARATE EXPERIENCES (product contract):
 *   - the ordinary compact `Nutrition & Macros` card is ALWAYS visible; when a
 *     recognized saved Advanced result exists its compact values are DERIVED
 *     from that saved block (single authority, no second stored dataset);
 *   - Advanced Nutrition is a SEPARATE secondary card for the reviewed USDA
 *     match/portion/Apply workflow.
 *
 * A saved Advanced result never hides or replaces the normal card. Stale,
 * unsupported, and malformed saved blocks are still surfaced explicitly, and the
 * Advanced workflow never writes on view.
 */
export const RecipeNutritionSection: React.FC<RecipeNutritionSectionProps> = ({
  recipe,
  presentation,
  servings,
  network,
  readOnly = false,
  onUpdateNutrition,
  advancedNutritionSession,
  advancedNutritionBundleStatus,
  onLoadAdvancedNutritionBundle,
  advancedNutritionAiAvailability,
  onApplyAdvancedNutrition,
  nutritionAuthority,
  onResolveAdvancedNutritionAi,
  onResolveAdvancedNutritionAiFirst,
  onEvaluateAdvancedNutritionCooking,
  onResearchAdvancedNutritionAi,
  onSearchBrandedFoods,
  onEstimateMassesWithAi,
  onEstimateNutrientsWithAi,
  onReviewRecipeContextWithAi,
}) => {
  if (readOnly) {
    return (
      <section id="recipe-nutrition-section" aria-label="Nutrition" className="space-y-3">
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--text-secondary,#9CA3AF)]">
            Nutrition
          </span>
          <span aria-hidden="true" className="h-px flex-1 bg-[var(--color-rule,var(--border-subtle,rgba(255,255,255,0.08)))]" />
        </div>
        <p
          data-testid="builtin-nutrition-readonly"
          className="rounded-xl border-l-[3px] border-l-[var(--accent-text,#F59E0B)] bg-[var(--bg-elevated,#1E1E1E)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]"
        >
          Nutrition calculation and editing are available in your saved personal copy. Save this
          built-in recipe to My Vault first.
        </p>
      </section>
    );
  }

  const advancedPreferred = presentation.advanced_preferred;
  // Compact normal values derived from the saved Advanced block (single
  // authority). Undefined when no recognized Advanced result exists, in which
  // case the normal card shows the recipe's own stored nutrition.
  const derivedNutrition = deriveAdvancedCompactNutrition(presentation);
  // A recognized but INCOMPLETE Advanced result must not be shown as
  // whole-recipe compact totals; the normal card shows an incomplete state.
  const advancedIncomplete =
    advancedPreferred && !presentation.advanced_complete
      ? {
          resolved: presentation.advanced_resolved_count,
          total: presentation.advanced_ingredient_count,
          unresolved: presentation.advanced_unresolved_count,
          excluded: presentation.advanced_excluded_count,
          stale: presentation.advanced_stale,
        }
      : undefined;
  const legacyVisible = onUpdateNutrition !== undefined;
  const legacyFallbackNote =
    presentation.kind === 'advanced_unsupported' || presentation.kind === 'advanced_invalid';

  return (
    <section
      id="recipe-nutrition-section"
      aria-label="Nutrition"
      className="space-y-3"
    >
      <div className="flex items-center gap-3">
        <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--text-secondary,#9CA3AF)]">
          Nutrition
        </span>
        <span aria-hidden="true" className="h-px flex-1 bg-[var(--color-rule,var(--border-subtle,rgba(255,255,255,0.08)))]" />
      </div>

      {presentation.kind === 'advanced_stale' && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] border-l-[3px] border-l-[var(--accent-text,#F59E0B)] bg-[var(--bg-elevated,#1E1E1E)] p-3 text-[11px] leading-relaxed text-[var(--text-primary,#F3F4F6)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text,#F59E0B)]" aria-hidden="true" />
          <span>
            Saved Advanced Nutrition may be out of date for the current recipe
            {presentation.stale_reasons.includes('servings_changed') ? ' (servings changed)' : ''}
            {presentation.stale_reasons.includes('ingredients_changed') ? ' (ingredients changed)' : ''}
            {presentation.stale_reasons.includes('quantity_conflict') ? ' (saved grams conflict with written ingredient weights)' : ''}.
            Recalculate and Apply to update it.
          </span>
        </div>
      )}

      {presentation.advanced_verification_required && (
        <div
          data-testid="advanced-supplement-verification-required"
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] border-l-[3px] border-l-[var(--accent-text,#F59E0B)] bg-[var(--bg-elevated,#1E1E1E)] p-3 text-[11px] leading-relaxed text-[var(--text-primary,#F3F4F6)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text,#F59E0B)]" aria-hidden="true" />
          <span>
            Saved Advanced Nutrition includes supplemental AI estimates that need
            verification against the pinned USDA source. Open Advanced Nutrition to
            verify them before using these totals; the saved values remain available
            for review.
          </span>
        </div>
      )}

      {presentation.kind === 'advanced_unsupported' && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] border-l-[3px] border-l-[var(--accent-text,#F59E0B)] bg-[var(--bg-elevated,#1E1E1E)] p-3 text-[11px] leading-relaxed text-[var(--text-primary,#F3F4F6)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text,#F59E0B)]" aria-hidden="true" />
          <span>
            Saved Advanced Nutrition uses a newer format this version cannot read. It is preserved and
            will not be replaced.
          </span>
        </div>
      )}

      {presentation.kind === 'advanced_invalid' && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] border-l-[3px] border-l-[var(--accent-text,#F59E0B)] bg-[var(--bg-elevated,#1E1E1E)] p-3 text-[11px] leading-relaxed text-[var(--text-primary,#F3F4F6)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text,#F59E0B)]" aria-hidden="true" />
          <span>
            Saved Advanced Nutrition data cannot be read safely. It is preserved and will not be
            replaced.
          </span>
        </div>
      )}

      {/* The ordinary compact Nutrition & Macros presentation ALWAYS remains
          visible. When a recognized Advanced result exists its values are
          derived from that saved block. */}
      {legacyVisible && (
        <div className="space-y-2">
          {legacyFallbackNote && (
            <p className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary,#9CA3AF)]">
              <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Legacy estimate — shown only because saved Advanced Nutrition is unavailable.</span>
            </p>
          )}
          <RecipeNutritionCard
            recipe={recipe}
            servings={servings}
            network={network}
            derivedNutrition={derivedNutrition}
            derivedPartialNutrients={advancedPartialNutrients(presentation)}
            derivedSourceLabel={derivedNutrition ? (() => {
              if (presentation.advanced?.schema === 5 || (presentation.advanced?.schema === 6 || presentation.advanced?.schema === 7 || presentation.advanced?.schema === 8)) {
                const contributions = presentation.advanced.ai_contributions ?? [];
                const hasBranded = contributions.some((line) => line.source_kind === 'usda_branded');
                const hasAi = contributions.some((line) => line.classification === 'ai_estimate');
                if (hasBranded && hasAi) return 'Advanced Nutrition · includes USDA Branded and AI estimates';
                if (hasBranded) return 'Advanced Nutrition · includes USDA Branded evidence';
                if (hasAi) return 'Advanced Nutrition · includes AI estimates';
                if ((presentation.advanced.schema === 6 || presentation.advanced.schema === 7 || presentation.advanced.schema === 8) && (presentation.advanced.nutrient_supplements?.length ?? 0) > 0) {
                  return 'Advanced Nutrition · includes supplemental AI estimates';
                }
                return 'Advanced Nutrition · reviewed contributions';
              }
              return presentation.advanced?.schema === 4 && presentation.advanced.ingredients.some(e => e.quantity_estimate)
                ? 'USDA nutrients · includes accepted quantity estimates'
                : 'Advanced Nutrition · USDA reviewed';
            })() : undefined}
            advancedIncomplete={advancedIncomplete}
            hideLegacyEstimator
            onUpdateNutrition={(nut) => onUpdateNutrition?.(nut)}
          />
        </div>
      )}

      {/* Advanced Nutrition stays a SEPARATE secondary card. */}
      <AdvancedNutritionCard
        recipe={recipe}
        session={advancedNutritionSession}
        servings={servings}
        bundleStatus={advancedNutritionBundleStatus}
        onLoadBundle={onLoadAdvancedNutritionBundle}
        advancedNutritionAiAvailability={advancedNutritionAiAvailability}
        onApplyAdvancedNutrition={onApplyAdvancedNutrition}
        nutritionAuthority={nutritionAuthority}
        savedAdvancedBlock={presentation.advanced}
        onResolveWithAi={onResolveAdvancedNutritionAi}
        onResolveWithAiFirst={onResolveAdvancedNutritionAiFirst}
        onEvaluateCookingAdjustments={onEvaluateAdvancedNutritionCooking}
        onResearchNutritionWithAi={onResearchAdvancedNutritionAi}
        onSearchBrandedFoods={onSearchBrandedFoods}
        onEstimateMassesWithAi={onEstimateMassesWithAi}
        onEstimateNutrientsWithAi={onEstimateNutrientsWithAi}
        onReviewRecipeContextWithAi={onReviewRecipeContextWithAi}
      />
    </section>
  );
};

export default RecipeNutritionSection;
