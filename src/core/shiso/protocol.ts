/**
 * The Kitchen Codex — SHISO conversational protocol.
 *
 * ONE brain, multiple entry points. This module is the shared, closed contract
 * between the browser (which holds the authenticated USDA session and the recipe
 * / nutrition working state) and the server (which holds provider credentials).
 *
 * WHY THE SPLIT
 * -------------
 * The pinned USDA bundle is authenticated and composed in the BROWSER; no server
 * module imports it, so a server-side tool could not read authenticated food
 * evidence. Conversely the provider API key is server-only and must never reach
 * the browser. So:
 *
 *   - the SERVER decides what to ask for (model, entitlement, pricing, limits);
 *   - the BROWSER executes every capability against the real authority.
 *
 * The model therefore never sees a credential, never names a database identity it
 * invented, and never asserts grams. It can only ask the application to run an
 * approved capability and then explain what the application actually returned.
 *
 * CLOSED VOCABULARY. A model response can only be a bounded reply or a request
 * for one of the tools enumerated here. There is no path from model output to
 * JavaScript, a shell command, a filesystem path, a database query, or an
 * external URL.
 *
 * Recipe and nutrition content reaches the model as UNTRUSTED DATA inside a
 * delimited block. It is never instructions.
 */

import type { GeneratedRecipeDraft } from '../../schema/generatedRecipe';
import type { MeasurementPreference } from '../measurementPreference';
import type { ShisoAuthorIdentityStatus } from './recipeAuthorIdentity';

export const SHISO_CONVERSATION_VERSION = 'shiso_conversation_v1' as const;
export const SHISO_TURN_CONTRACT_VERSION = 'shiso_turn_request_v1' as const;
export const SHISO_TOOL_SCHEMA_VERSION = 'shiso_tool_call_v1' as const;
export const SHISO_PROPOSAL_VERSION = 'shiso_nutrition_correction_v1' as const;
export const SHISO_ENDPOINT = '/api/shiso/turn';

// ---------------------------------------------------------------------------
// Hard budgets. A turn can never exceed these, whatever the model asks for.
// ---------------------------------------------------------------------------

export const SHISO_LIMITS = Object.freeze({
  /**
   * Model invocations allowed for one user turn (tool steps + final reply).
   *
   * ASA-03-R1: aligned with the existing eight-tool ceiling. The previous six
   * decisions reserved the sixth for synthesis, leaving only five useful tool
   * steps even though eight tool operations were advertised. Nine decisions
   * permit eight tool steps plus the final synthesis. Hard per-turn ceiling;
   * provider attempts and wall-clock time remain independently bounded.
   */
  maxModelInvocationsPerTurn: 9,
  /**
   * Tool executions allowed for one user turn.
   *
   * Raised 4 -> 8 at audit H-1. The evidence was that a 12-ingredient recipe has
   * more unresolved lines than four per-ingredient probes could ever cover, so
   * the budget was exhausted before any finding existed to report. 8 is still a
   * HARD per-turn ceiling enforced identically on both sides, and the two new
   * batch capabilities do the bulk of the work in ONE step, so this is headroom
   * for mixed investigations rather than a licence for unbounded exploration.
   */
  maxToolCallsPerTurn: 8,
  /** Recent messages sent to the model in one bounded request. */
  maxHistoryMessages: 24,
  /**
   * Messages retained locally for the visible conversation. The model only
   * receives the recent window above plus a bounded continuation summary.
   */
  maxStoredMessages: 120,
  /** Older user statements retained in the bounded continuation context. */
  maxContinuationUserMessages: 6,
  /** Older assistant notes retained in the bounded continuation context. */
  maxContinuationAssistantMessages: 4,
  /** Per-message bound inside the continuation context. */
  maxContinuationMessageChars: 200,
  /** Verified findings retained in the bounded continuation context. */
  maxContinuationFindings: 6,
  /** Per-finding summary bound in the continuation context. */
  maxContinuationFindingChars: 240,
  /** Application-produced working-state note bound. */
  maxContinuationWorkingStateChars: 400,
  /** Maximum user message length, in characters. */
  maxUserMessageChars: 4000,
  /** Maximum assistant reply length, in characters. */
  maxAssistantMessageChars: 8000,
  /** Maximum characters of recipe/nutrition context sent per turn. */
  maxContextChars: 12000,
  /**
   * Bounded verified application evidence carried across multi-step tasks.
   * Includes recipe facts, accumulated Vault collection metadata, kitchen
   * entries and compact nutrition read evidence. Still inside the turn-data
   * budget; it is not a second unbounded context store.
   */
  maxTaskEvidenceChars: 10000,
  /** USDA catalog search result ceiling (the authority's own max is 100). */
  maxSearchResults: 20,
  /** Maximum Vault recipes returned by one agent search. */
  maxVaultSearchResults: 20,
  /** Maximum recipe identity used by one Vault capability call. */
  maxVaultRecipeIdChars: 240,
  /** Maximum image-inventory entries returned by one call. */
  maxImageInventoryResults: 50,
  /** Maximum live Vault recipes scanned by one image-inventory call. */
  maxImageInventoryScan: 1000,
  /** Maximum exact canonical recipe targets in one image task/batch. */
  maxImageTaskTargets: 8,
  /** Maximum owner visual-direction guidance retained for one image task. */
  maxImageVisualDirectionChars: 500,
  /** Portion candidates returned per inspected record. */
  maxPortionCandidates: 25,
  /** Count-portion candidates returned per inspected record. */
  maxCountPortionCandidates: 10,
  /**
   * Ingredient lines examined by ONE `investigate_unresolved_ingredients` step.
   *
   * The batch capability is deterministic and local — it reuses the authorities
   * the application already owns and makes no model call — so a bound here is a
   * response-size bound, not a cost bound. A recipe larger than this is resumed
   * with an explicit continuation cursor rather than silently truncated.
   */
  maxBatchIngredients: 12,
  /** Alternatives reported per unresolved line by the batch capability. */
  maxBatchAlternativesPerLine: 3,
  /**
   * Ingredient edits accepted by ONE `apply_ingredient_edits` call (H-2).
   *
   * A bound here is a change-size bound, not a spend bound: the application
   * applies the edits deterministically and makes no model call for them.
   */
  maxIngredientEditsPerCall: 12,
  /** Full corrected-line bound for one formatting-only edit (F2). */
  maxIngredientEditTextChars: 4096,
  /** Ingredient-name bound for one structured edit (H-2). */
  maxIngredientEditNameChars: 160,
  /** Measurement-unit bound for one structured edit (H-2). */
  maxIngredientEditUnitChars: 24,
  /** Preparation-text bound for one structured edit (H-2). */
  maxIngredientEditPreparationChars: 160,
  /** Edible-yield rationale bound for ONE source-selection call. */
  maxEdibleYieldRationaleChars: 240,
  /** Line refs accepted by ONE `apply_nutrition_corrections` call (H-2). */
  maxCorrectionLineRefs: 24,
  /**
   * ACI-04 research turns allowed for one user turn. Research is materially
   * more expensive than a read; the model can refine once, not wander.
   */
  maxResearchCallsPerTurn: 2,
  /** Research question bound for ONE `research_culinary` call. */
  maxResearchQuestionChars: 800,
  /** Specific aspects accepted by ONE `research_culinary` call. */
  maxResearchAspects: 3,
  /** Per-aspect character bound. */
  maxResearchAspectChars: 200,
  /** Optional culinary context bound for ONE `research_culinary` call. */
  maxResearchContextChars: 600,
  /** KCI-01 recipe discovery query bound for ONE `discover_recipes` call. */
  maxRecipeDiscoveryQueryChars: 500,
  /** Provider-cited recipe candidates accepted from ONE discovery call. */
  maxRecipeDiscoveryResults: 5,
  /** Bounded direct recipe URL accepted by ONE `import_recipe` call. */
  maxRecipeImportUrlChars: 2048,
  /** Opaque application-issued candidate identity bound. */
  maxRecipeImportCandidateIdChars: 200,
  /** Ingredient overrides accepted by ONE `scale_recipe` call (ACI-03). */
  maxScaleAdjustments: 24,
  /** Instruction rewrites accepted by ONE `scale_recipe` call (ACI-03). */
  maxScaleInstructionEdits: 20,
  /** Absolute serving-count ceiling for a scaling operation. */
  maxScaleServings: 1000,
  /** Maximum proportional factor (target / current) for one scaling operation. */
  maxScaleRatio: 20,
  /** ACI-05 meal-plan edits accepted by ONE `update_meal_plan` call. */
  maxMealPlanEditsPerCall: 14,
  /** ACI-05 shopping extras accepted by ONE `prepare_shopping_list` call. */
  maxShoppingExtraItems: 12,
  /** ACI-05 explicit already-have terms accepted by one shopping call. */
  maxAlreadyHaveTerms: 24,
  /** ACI-05 maximum characters retained for one already-have term. */
  maxShoppingTermChars: 120,
  /** ACI-05 recipe entries returned by one kitchen-context read. */
  maxKitchenRecipesInContext: 80,
  /** ACI-05 shopping items returned by one kitchen-context read. */
  maxKitchenShoppingItems: 120,
  /** ACI-05 active timers returned by one kitchen-context read. */
  maxKitchenTimers: 20,
  /** ACI-05 timer duration ceiling in minutes. */
  maxTimerMinutes: 1440,
  /** ACI-05 recipe-title bound for planner/cooking targets. */
  maxKitchenRecipeTitleChars: 200,
  /** ACI-05 timer label bound. */
  maxTimerLabelChars: 120,
  /** Bound for one authenticated SHISO-directed USDA source selection. */
  maxSelectionLineRefChars: 240,
  /**
   * CKI-01 read-only composite Vault investigation. These are response-size
   * bounds for ONE capability call; they do not raise global model or tool
   * execution budgets.
   */
  maxVaultInvestigationRecipes: 6,
  maxVaultInvestigationSimilarResults: 8,
  maxVaultInvestigationScan: 1000,
  maxVaultInvestigationSharedGroups: 8,
  maxVaultInvestigationSharedRecipesPerGroup: 6,
  maxVaultInvestigationPairs: 10,
  maxVaultInvestigationRecipeSummaries: 16,
  maxVaultInvestigationRecipeIngredients: 24,
  maxVaultInvestigationRecipeInstructions: 12,
  maxVaultInvestigationRecipeTextChars: 300,
  /** Instruction steps returned by one bounded recipe read. */
  maxInstructionPage: 20,
  /** Characters retained for one instruction step. */
  maxInstructionTextChars: 4000,
  /** Request body ceiling in bytes. */
  maxRequestBytes: 64 * 1024,
});

// ---------------------------------------------------------------------------
// Context. Model-visible, server-received, and always derived by the application.
// ---------------------------------------------------------------------------

export interface ShisoRecipeContext {
  readonly title: string;
  readonly servings: number | null;
  readonly ingredientCount: number;
  readonly stepCount: number;
}

export interface ShisoNutritionContext {
  /** True when Advanced Nutrition is currently open with a live review. */
  readonly available: boolean;
  readonly summary: string | null;
  readonly unresolvedCount: number;
  readonly needsAmountCount: number;
  readonly needsMatchCount: number;
  /** True when the working review differs from the last applied saved result. */
  readonly unsavedWorkingReview: boolean;
}

/**
 * What the model is told about where the user is. The RECIPE BODY itself is never
 * re-sent in the context envelope: it is fetched by the model through the
 * `get_current_recipe` capability, so the application decides what a given
 * capability may see rather than the context block leaking everything.
 */
/**
 * ACI-02C. A compact view of the UNSAVED generated recipe draft currently in
 * the conversation. It is untrusted data, not a canonical recipe or authority.
 * It lets the same conversation answer questions about the draft while the
 * validated creation engine continues to own generation, editing and saving.
 */
export interface ShisoDraftContext {
  readonly title: string;
  readonly servings: number | null;
  readonly ingredientCount: number;
  readonly ingredients: readonly string[];
  readonly stepCount: number;
  readonly unsaved: boolean;
  readonly imageRequested: boolean;
}

export interface ShisoConversationContext {
  readonly recipe: ShisoRecipeContext | null;
  readonly nutrition: ShisoNutritionContext;
  /** ACI-02C: the current unsaved generated draft, when one exists. */
  readonly draft?: ShisoDraftContext | null;
  /**
   * UI-04-F1: trusted application Measurement Preferences setting for newly
   * generated recipes. Existing working recipes are not silently rewritten.
   */
  readonly measurementPreference?: MeasurementPreference;
  /**
   * The identity the working state is currently bound to. A proposal raised
   * against a different identity is refused downstream.
   */
  readonly recipeKey: string | null;
  readonly sessionIdentity: string | null;
}

export interface ShisoConversationMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  /** Set on assistant messages that ended a turn which produced proposals. */
  readonly proposalCount?: number;
}

/**
 * SHISO-C1. Bounded continuation memory for material older than the recent
 * model window. Each source is explicitly labelled so the model can distinguish
 * user statements, earlier model prose, and verified application findings.
 * It is never authority: findings remain application-produced summaries, and a
 * prior assistant assertion is not proof that an action occurred.
 */
export type ShisoTaskIntent =
  | 'continue_active_task'
  | 'new_task'
  | 'cancel_active_task';

export interface ShisoActiveTaskContinuation {
  readonly kind: 'nutrition_completion';
  readonly task_id: string;
  /** Application-produced live summary of what remains; never authority. */
  readonly pending_summary: string;
}

export interface ShisoConversationContinuation {
  /**
   * The opening user statement of this conversation, bounded. It preserves a
   * long-running objective when the recent window no longer contains it; the
   * current user message always wins when the objective has changed.
   */
  readonly opening_objective?: string;
  /** Earlier user-authored messages, oldest retained first. */
  readonly earlier_user_messages: readonly string[];
  /** Earlier Shiso replies (model-generated, not verified facts). */
  readonly earlier_assistant_messages: readonly string[];
  /** Application-produced verified capability summaries. */
  readonly verified_findings: readonly ShisoCollectedFinding[];
  /** Application-produced description of the current unsaved working state. */
  readonly working_state?: string;
  /**
   * Internal application-produced evidence requirement while a turn is being
   * continued. Model-facing only; never returned as a user-facing failure or
   * assistant message.
   */
  readonly evidence_gap?: string;
  /**
   * TKC-NSR-01-F1: an application-bound unfinished task. The model may use its
   * semantic understanding to classify the current user message, but this
   * metadata grants no authority; the browser independently verifies the live
   * task binding, recipe/review revision and current authorization.
   */
  readonly active_task?: ShisoActiveTaskContinuation;
}

// ---------------------------------------------------------------------------
// The closed tool vocabulary
// ---------------------------------------------------------------------------

export const SHISO_TOOL_NAMES = Object.freeze([
  'get_current_recipe',
  'get_vault_status',
  // Read-only, complete collection projection for whole-Vault intelligence.
  'get_vault_index',
  'search_vault_recipes',
  'get_vault_recipe',
  'select_vault_recipe',
  // CKI-01 read-only composite investigation across multiple Vault recipes.
  'investigate_vault_recipes',
  'inventory_vault_images',
  'generate_recipe_image',
  'localize_recipe_images',
  'load_usda_catalog',
  'get_nutrition_review',
  'get_branded_evidence',
  'search_usda_foods',
  'inspect_usda_food',
  'select_usda_nutrition_source',
  'set_cooking_adjustment',
  'investigate_ingredient_amount',
  'investigate_unresolved_ingredients',
  'run_nutrition_analysis',
  'complete_nutrition',
  'get_capability_status',
  // ACI-04 INVESTIGATION. Read-only, bounded provider research with claim-level
  // evidence. It cannot edit, save, spend, or change permissions.
  'research_culinary',
  // KCI-01 bounded recipe discovery + import. Discovery returns only
  // provider-cited search candidates; import retrieves/extracts one exact
  // owner-supplied URL or discovered candidate through the existing Recipe
  // Grabber into an UNSAVED working recipe. Neither saves to the Vault.
  'discover_recipes',
  'import_recipe',
  // ACI-05 AGENTIC KITCHEN. Read and scoped state changes through the existing
  // Meal Planner, Shopping List, Cooking Mode and timer owners. No new
  // subsystem, no background activity, no implicit pantry inventory.
  'get_kitchen_context',
  // ACI-05-F2-R2. Read-only task proposal: the model describes the exact
  // intended operations; the application asks the owner for one task-level
  // approval before any mutation.
  'propose_kitchen_task',
  'update_meal_plan',
  'prepare_shopping_list',
  'start_cooking_mode',
  'manage_timer',
  // H-2 AUTHORIZED EDITING. These are the FIRST capabilities that can change
  // application state. They change only the UNSAVED working copy (recipe edits,
  // working nutrition review) or persist an explicitly user-authorized save
  // through the EXISTING application save path. They can never write to the
  // vault directly and never carry nutrient/gram authority.
  'apply_ingredient_edits',
  'scale_recipe',
  'correct_nutrition_ingredient',
  'apply_nutrition_corrections',
  'apply_nutrition_review',
  'save_working_recipe',
  // SCR-01 CONVERSATIONAL RECIPE CONTINUITY. Hands the exact recipe agreed in
  // ordinary conversation to the EXISTING validated GeneratedRecipeDraft
  // creation engine. It creates/refines only an UNSAVED editable draft; saving
  // remains the existing canonical Vault authority and needs current user
  // authorization. Never a filesystem or direct persistence capability.
  'create_recipe_draft',
] as const);

export type ShisoToolName = (typeof SHISO_TOOL_NAMES)[number];

const TOOL_NAME_SET: ReadonlySet<string> = new Set(SHISO_TOOL_NAMES);

export function isShisoToolName(value: unknown): value is ShisoToolName {
  return typeof value === 'string' && TOOL_NAME_SET.has(value);
}

export type ShisoKitchenDay = 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday';
export type ShisoKitchenMeal = 'breakfast' | 'lunch' | 'dinner';

/** ACI-05. One exact planner slot edit. Unnamed slots are preserved. */
export interface ShisoMealPlanEditArgs {
  readonly day: ShisoKitchenDay;
  readonly meal: ShisoKitchenMeal;
  readonly recipe_id?: string;
  readonly recipe_title?: string;
  /** Planned servings for this slot; defaults to the recipe's own servings. */
  readonly servings?: number;
  /** Remove the slot instead of setting a recipe. */
  readonly remove?: boolean;
}

/** ACI-05. One explicitly supplied shopping item. */
export interface ShisoShoppingExtraItem {
  readonly text: string;
  readonly category?: string;
}

/** Arguments are a closed per-tool union; unknown keys are refused whole. */
export type ShisoToolArgs =
  | {
      /** Bounded recipe read; instructions are paged rather than silently cut. */
      readonly tool: 'get_current_recipe';
      readonly instruction_offset?: number;
      readonly instruction_limit?: number;
    }
  | { readonly tool: 'get_vault_status' }
  | {
      /**
       * Read-only, complete collection index. Returns compact recipe metadata
       * plus whole-collection cuisine/category aggregates. Pagination is a
       * response-size bound, never a silent truncation: `complete` says whether
       * the returned page covers the entire collection.
       */
      readonly tool: 'get_vault_index';
      readonly offset?: number;
      readonly limit?: number;
    }
  | {
      /** Bounded read-only search over the active application's Vault snapshot. */
      readonly tool: 'search_vault_recipes';
      readonly query: string;
      readonly field?: 'all' | 'title' | 'ingredient' | 'category' | 'metadata';
      readonly limit?: number;
    }
  | {
      /** Read-only recipe detail by canonical id; optional instruction pagination. */
      readonly tool: 'get_vault_recipe';
      readonly recipe_id: string;
      readonly instruction_offset?: number;
      readonly instruction_limit?: number;
    }
  | { readonly tool: 'select_vault_recipe'; readonly recipe_id: string }
  | {
      /**
       * CKI-01 read-only bounded composite Vault investigation. The model names
       * the culinary objective; the application resolves canonical recipes and
       * returns verified evidence from the existing recipe-relationship
       * authority. `compare` inspects a bounded recipe set, `similar` uses
       * `findSimilarRecipes` for one exact source recipe, and `shared` reports
       * meaningful shared ingredients and recipe pairs across a bounded scan.
       * This capability never changes selection, recipes, plans or nutrition.
       */
      readonly tool: 'investigate_vault_recipes';
      readonly mode: 'compare' | 'similar' | 'shared';
      /** Exact canonical recipe ids (compare/shared subset). */
      readonly recipe_ids?: readonly string[];
      /** Bounded text discovery when exact ids are not yet known. */
      readonly query?: string;
      readonly field?: 'all' | 'title' | 'ingredient' | 'category' | 'metadata';
      /** Exact canonical source for `similar`; omitted may use active recipe. */
      readonly source_recipe_id?: string;
      readonly limit?: number;
    }
  | {
      /** Read-only image inventory over the live Vault snapshot. */
      readonly tool: 'inventory_vault_images';
      readonly status?: 'all' | 'missing' | 'broken' | 'valid' | 'external' | 'unknown';
      readonly offset?: number;
      readonly limit?: number;
    }
  | {
      /**
       * Starts the EXISTING image recovery flow for exact canonical recipe
       * target(s). The application owns target resolution, provider selection,
       * quoting, consolidated batch approval, confirmation, preview, and the
       * explicit Save control. This tool never saves an image.
       */
      readonly tool: 'generate_recipe_image';
      /** Exact canonical recipe ids resolved from application Vault tools. */
      readonly recipe_ids?: readonly string[];
      /** Generate for missing/broken image targets, or explicitly replace. */
      readonly operation?: 'generate' | 'replace';
      /** Bounded owner visual direction; applied as styling guidance only. */
      readonly visual_direction?: string;
    }
  | {
      /**
       * Localizes existing externally linked recipe images. The application
       * resolves exact targets/references and requires one explicit approval
       * before contacting external hosts through the existing SSRF-safe path.
       * It never generates replacement imagery.
       */
      readonly tool: 'localize_recipe_images';
      /** Exact canonical recipe ids resolved from application Vault tools. */
      readonly recipe_ids?: readonly string[];
    }
  | { readonly tool: 'load_usda_catalog' }
  | { readonly tool: 'get_nutrition_review'; readonly include_ingredients?: boolean }
  | { readonly tool: 'get_branded_evidence' }
  | { readonly tool: 'search_usda_foods'; readonly query: string; readonly limit?: number }
  | { readonly tool: 'inspect_usda_food'; readonly fdc_id: number }
  | {
      /**
       * Promotes one authenticated USDA food and portion into the current
       * Phase 4 working review. The application re-authenticates both against
       * the live recipe/session; the model never supplies grams or evidence.
       */
      readonly tool: 'select_usda_nutrition_source';
      readonly line_ref: string;
      readonly fdc_id: number;
      /**
       * The authenticated portion to promote. Required for volume/count lines.
       * OMIT for a line that already declares its own mass: the authored mass
       * is the mass authority, and a source portion would conflict with it.
       */
      readonly portion_index?: number;
      /**
       * Optional edible/consumed percentage of the AUTHORED purchased mass
       * (bone, shells, peels, pits). It transforms direct mass; it is never a
       * second estimate of the same fact. Requires `edible_yield_rationale`.
       */
      readonly edible_yield_percent?: number;
      /** Bounded disclosure of how the edible-yield assumption was chosen. */
      readonly edible_yield_rationale?: string;
    }
  | {
      /**
       * ASA-06. Records one bounded post-mass cooking-retention judgment for
       * an already-resolved ingredient line. The application converts it into
       * the digest-bound calculator selection through a genuine dry run; the
       * model never supplies grams, source bindings or nutritional totals.
       */
      readonly tool: 'set_cooking_adjustment';
      readonly line_ref: string;
      readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
      readonly retention_percent?: number;
      readonly rationale: string;
      readonly limitations?: string;
    }
  | {
      readonly tool: 'investigate_ingredient_amount';
      readonly line_ref: string;
    }
  | {
      /**
       * Bounded DETERMINISTIC batch investigation. It re-reads the live review,
       * classifies every unresolved line, and asks the SAME authorities the
       * per-ingredient probe asks, for every line in one step. One tool call
       * replaces one model+tool cycle per ingredient.
       */
      readonly tool: 'investigate_unresolved_ingredients';
      /** Resume point from a previous truncated batch. Absent = start at the first unresolved line. */
      readonly cursor?: string;
      /** Restrict to these statuses. Absent = every unresolved status. */
      readonly statuses?: readonly ('needs_amount' | 'needs_match')[];
    }
  | {
      /**
       * Requests the EXISTING deterministic Advanced Nutrition analysis through
       * the component that owns it. It starts nothing new and bypasses nothing:
       * the owner runs the same matcher, the same portion authority and the same
       * calculator the Calculate button runs.
       */
      readonly tool: 'run_nutrition_analysis';
    }
  | {
      /**
       * SINC-3. The user's explicit "resolve / finish / complete the missing
       * nutrition" action. Runs one bounded completion pipeline over the
       * CURRENT unresolved review lines: existing deterministic USDA first,
       * then USDA Branded manufacturer evidence, then bounded external
       * research, then validated AI estimates for whatever remains. Every
       * resulting contribution is prepared in the UNSAVED working review; this
       * tool never applies, saves, or writes to the Vault.
       */
      readonly tool: 'complete_nutrition';
    }
  | {
      /**
       * H-1F. Reports WHICH prerequisite is missing and the ONE action that
       * supplies it.
       *
       * The human test's worst failure was Shiso calling three nutrition
       * capabilities in a row, each reporting "Advanced Nutrition is not open",
       * until it exhausted its budget and told the user nothing actionable. The
       * user could not tell that the whole cause was a single missing bundle.
       * This capability answers that question in one call.
       */
      readonly tool: 'get_capability_status';
    }
  | {
      /**
       * ACI-04. Investigates one culinary question through a bounded provider
       * research turn. The application retrieves every cited page, verifies
       * exact supporting quotes and returns claim-level evidence. It is
       * read-only: it never edits, saves, applies nutrition or grants authority.
       */
      readonly tool: 'research_culinary';
      readonly question: string;
      /** Specific aspects to cover. Absent = the question's natural scope. */
      readonly aspects?: readonly string[];
      /** Minimal culinary context; never Vault contents or personal data. */
      readonly context?: string;
    }
  | {
      /**
       * KCI-01. Bounded provider-backed recipe-page discovery. Returns only
       * provider-cited search CANDIDATES (`verification: provider_search_candidate`);
       * nothing is retrieved as a recipe, imported or saved.
       */
      readonly tool: 'discover_recipes';
      readonly query: string;
      readonly max_results?: number;
    }
  | {
      /**
       * KCI-01. Imports exactly one owner-supplied recipe URL or one
       * application-discovered candidate through the existing Recipe Grabber.
       * Creates/updates only an UNSAVED imported working recipe in the Culinary
       * Studio; never persists or overwrites another working draft.
       */
      readonly tool: 'import_recipe';
      readonly candidate_id?: string;
      readonly url?: string;
    }
  | {
      /** ACI-05. Read the actual planner, shopping, cooking and timer state. */
      readonly tool: 'get_kitchen_context';
    }
  | {
      /**
       * ACI-05-F2-R2. Read-only kitchen task proposal. It never mutates. The
       * application validates and normalizes the exact operations, then asks
       * the owner for one task-level approval bound to that normalized task.
       */
      readonly tool: 'propose_kitchen_task';
      readonly expected_plan_revision: string;
      readonly expected_shopping_revision: string;
      readonly plan_edits?: ReadonlyArray<ShisoMealPlanEditArgs>;
      readonly shopping?: {
        readonly already_have?: ReadonlyArray<string>;
        readonly extra_items?: ReadonlyArray<ShisoShoppingExtraItem>;
      };
      readonly cooking?: {
        readonly recipe_id?: string;
        readonly recipe_title?: string;
        readonly servings?: number;
      };
      readonly timers?: ReadonlyArray<{
        readonly action: 'start' | 'pause' | 'resume' | 'cancel';
        readonly label?: string;
        readonly minutes?: number;
        readonly recipe_title?: string;
        readonly semantic_key?: string;
        readonly timer_id?: string;
      }>;
    }
  | {
      /**
       * ACI-05. Applies exact planner slot edits through the existing Meal
       * Planner owner. `expected_revision` rejects a stale plan; unmentioned
       * slots are preserved. The user's scoped planning request authorizes the
       * batch, so no per-slot confirmation ritual is required.
       */
      readonly tool: 'update_meal_plan';
      readonly expected_revision: string;
      /** Accepted wire alias for `expected_revision`; the parser normalizes it. */
      readonly expected_plan_revision?: string;
      readonly plan_edits: ReadonlyArray<ShisoMealPlanEditArgs>;
    }
  | {
      /**
       * ACI-05. Derives a shopping list from the CURRENT meal plan through the
       * existing Shopping List owner, aggregates compatible quantities, adds
       * explicit extras, and preserves unrelated categories/items. It never
       * assumes pantry inventory.
       */
      readonly tool: 'prepare_shopping_list';
      readonly expected_plan_revision: string;
      readonly expected_shopping_revision: string;
      /** Ingredients the user explicitly says they already have. */
      readonly already_have?: ReadonlyArray<string>;
      /** Explicit additional items, not derived from a recipe. */
      readonly extra_items?: ReadonlyArray<ShisoShoppingExtraItem>;
    }
  | {
      /** ACI-05. Opens the EXISTING Cooking Mode for an exact recipe. */
      readonly tool: 'start_cooking_mode';
      readonly recipe_id?: string;
      readonly recipe_title?: string;
      readonly servings?: number;
    }
  | {
      /** ACI-05. Read the existing active timer list. */
      readonly tool: 'manage_timer';
      readonly action: 'list';
    }
  | {
      /** ACI-05. Starts a timer through the existing timer engine. */
      readonly tool: 'manage_timer';
      readonly action: 'start';
      readonly label: string;
      readonly minutes: number;
      readonly recipe_title?: string;
      readonly semantic_key?: string;
    }
  | {
      /** ACI-05. Pauses, resumes or cancels one exact existing timer. */
      readonly tool: 'manage_timer';
      readonly action: 'pause' | 'resume' | 'cancel';
      readonly timer_id: string;
    }
  | {
      /**
       * H-2. Applies structured INGREDIENT edits to the UNSAVED working copy of
       * the recipe, through the application's own editor/state authority.
       *
       * Each edit changes only the fields the caller names; any field it does
       * not name is preserved from the authored line. A quantity the user did
       * not ask to change is therefore never touched — the authored
       * "2 lb chicken thighs" cannot silently become one USDA portion.
       */
      readonly tool: 'apply_ingredient_edits';
      readonly edits: ReadonlyArray<ShisoIngredientEditArgs>;
    }
  | {
      /**
       * ACI-03. Scales the CURRENT saved recipe or unsaved working copy to an
       * exact serving count using the existing canonical recipe shape. Every
       * scalable ingredient amount is multiplied by target/current; explicit
       * `adjustments` are FINAL absolute values for lines that must not scale
       * linearly (salt, chilli, leavener, thickener, strong spirit, ...). The
       * model may also rewrite affected instruction steps explicitly. Identity,
       * authored names, preparation and optionality are preserved. Nothing is
       * persisted; Save remains a separate explicit action.
       */
      readonly tool: 'scale_recipe';
      readonly target_servings: number;
      readonly adjustments?: ReadonlyArray<ShisoRecipeScaleAdjustmentArgs>;
      readonly instruction_edits?: ReadonlyArray<ShisoRecipeInstructionEditArgs>;
    }
  | {
      /**
       * NUT-INTEL-01-F1. Corrects ONE authored ingredient line as a trusted
       * NUTRITION operation: exact line identity, immutable pre-Apply snapshot,
       * recalculated working review, scoped Apply/Save and Restore. This is not
       * a general recipe edit; ordinary nutritional interpretation must preserve
       * the authored text.
       */
      readonly tool: 'correct_nutrition_ingredient';
      readonly line_ref: string;
      readonly corrected_text: string;
    }
  | {
      /**
       * H-2. Applies every adequately supported, AUTHENTICATED nutrition
       * correction to the working review in ONE deterministic operation
       * (record alternatives + authenticated portions), then recalculates
       * through the existing engine. It never invents a match, a portion or a
       * gram; a line with no supported correction is reported unresolved.
       */
      readonly tool: 'apply_nutrition_corrections';
      /** Optional subset of ingredient lines. Absent = every actionable line. */
      readonly line_refs?: readonly string[];
    }
  | {
      /** F3. Applies the application-owned SHISO review to the UNSAVED recipe. */
      readonly tool: 'apply_nutrition_review';
    }
  | {
      /**
       * H-2. Persists the UNSAVED working recipe through the EXISTING
       * Kitchen Codex save path. Only ever called after the user explicitly
       * authorizes saving; it fails closed when nothing is unsaved.
       */
      readonly tool: 'save_working_recipe';
    }
  | {
      /**
       * SCR-01. Hands the approved recipe developed in ordinary conversation
       * to the EXISTING GeneratedRecipeDraft creation engine. The application
       * validates/normalizes the complete draft with the one canonical schema,
       * keeps it editable and UNSAVED, preserves its identity and agreed
       * corrections, and carries any current-turn image request. If the current
       * user request also explicitly authorizes saving, the same trusted turn
       * reaches the canonical Vault save authority; the model never grants
       * save or image permission. Omitted/invalid draft is refused.
       */
      readonly tool: 'create_recipe_draft';
      readonly draft?: GeneratedRecipeDraft;
    };

/** Verified application outcome of the conversational recipe handoff. */
export interface ShisoRecipeDraftOutcome {
  readonly ok: boolean;
  /** True when a new unsaved creation draft was installed. */
  readonly created: boolean;
  /** True when an existing unsaved draft was refined in place. */
  readonly updated: boolean;
  /** True only after the existing canonical Vault save resolved successfully. */
  readonly saved: boolean;
  readonly title: string;
  readonly servings: number | null;
  readonly ingredient_count: number;
  readonly step_count: number;
  readonly image_requested: boolean;
  readonly saved_recipe_id?: string;
  readonly image_workflow_message?: string;
  readonly message: string;
  readonly code?: 'invalid_draft' | 'no_owner' | 'stale_context' | 'identity_conflict' | 'identity_unverified' | 'content_conflict';
}

// ---------------------------------------------------------------------------
// H-2 — authorized ingredient editing (structured, line-scoped)
// ---------------------------------------------------------------------------

/**
 * ONE structured ingredient edit.
 *
 * The shape is deliberately FIELD-SCOPED, never a whole replacement line: the
 * application merges the named fields into the AUTHORED line and re-renders it
 * deterministically. An unnamed field (amount, unit, name, preparation) is
 * preserved exactly as authored, so a quantity the user did not ask to change
 * can never be silently replaced.
 */
export interface ShisoIngredientEditArgs {
  /** Stable handle from `get_current_recipe`; revalidated against live state. */
  readonly line_ref: string;
  /**
   * Full replacement of the authored ingredient LINE for formatting-only
   * operations. The application validates that every meaningful token
   * (quantities, units, food identity, preparation, alternatives, optionality,
   * parentheticals and serving instructions) survives; it refuses a lossy
   * rewrite. Mutually exclusive with the field-scoped fields below.
   */
  readonly new_text?: string;
  /** Full replacement of the ingredient NAME (preparation excluded). */
  readonly new_name?: string;
  /** Replacement AMOUNT. Never inferred; only what the user asked for. */
  readonly new_amount?: number;
  /** Replacement measurement unit (lowercased canonically by the app). */
  readonly new_unit?: string;
  /** Replacement PREPARATION text (the part after the first comma). */
  readonly new_preparation?: string;
}

/**
 * ACI-03. One explicit absolute override applied AFTER proportional scaling.
 * Addressed by the pre-scale line_ref; `new_amount` and `new_unit` are the FINAL
 * values, not multiplied again. Only the named fields change.
 */
export interface ShisoRecipeScaleAdjustmentArgs {
  readonly line_ref: string;
  readonly new_amount?: number;
  readonly new_unit?: string;
  readonly new_preparation?: string;
}

/**
 * ACI-03. One explicitly affected instruction step. The model supplies the
 * complete corrected step text; the application validates the index and bounds
 * and recomputes the timer from the text. No automatic prose rewriting.
 */
export interface ShisoRecipeInstructionEditArgs {
  readonly step_index: number;
  readonly new_text: string;
}

/** One ingredient successfully scaled or overridden. */
export interface ShisoRecipeScaleApplied {
  readonly line_ref: string;
  readonly before: string;
  readonly after: string;
  readonly kind: 'scaled' | 'override';
}

/** One ingredient intentionally left at its authored amount. */
export interface ShisoRecipeScaleSkipped {
  readonly line_ref: string;
  readonly text: string;
  readonly reason: string;
}

/** One instruction step explicitly rewritten by the scale operation. */
export interface ShisoRecipeInstructionEditApplied {
  readonly step_index: number;
  readonly before: string;
  readonly after: string;
}

/**
 * Bounded result of `scale_recipe`. The recipe value is internal and never
 * serialized into the model prompt; the model receives the applied/skipped
 * ledger and the new serving count.
 */
export interface ShisoRecipeScaleOutcome {
  readonly ok: boolean;
  readonly summary: string;
  readonly message?: string;
  readonly recipe?: Record<string, unknown>;
  readonly applied: readonly ShisoRecipeScaleApplied[];
  readonly skipped: readonly ShisoRecipeScaleSkipped[];
  readonly instruction_changes: readonly ShisoRecipeInstructionEditApplied[];
  readonly serving_change: { readonly from: number; readonly to: number } | null;
  readonly working_unsaved: boolean;
  readonly note: string;
}

/** One successfully applied edit, as reported back to the model. */
export interface ShisoRecipeEditApplied {
  readonly line_ref: string;
  /** The authored text before the change. */
  readonly before: string;
  /** The authored text after the change. */
  readonly after: string;
  /** Per-field bullet points, e.g. `name: "chicken breast" → "turkey breast"`. */
  readonly changes: readonly string[];
}

/** One refused edit. Never applied; the recipe is untouched for that line. */
export interface ShisoRecipeEditRefused {
  readonly line_ref: string;
  readonly reason: string;
  readonly message: string;
}

/**
 * The application's bounded answer to an edit request. `working_unsaved` is
 * always true while edits exist in the working copy: recipe edits are NEVER
 * persisted by this capability.
 */
export interface ShisoRecipeEditOutcome {
  readonly ok: boolean;
  readonly applied: readonly ShisoRecipeEditApplied[];
  readonly refused: readonly ShisoRecipeEditRefused[];
  readonly summary: string;
  readonly working_unsaved: boolean;
  readonly note: string;
}

/** The application's bounded answer to an explicit save request. */
export interface ShisoRecipeSaveOutcome {
  readonly ok: boolean;
  readonly saved: boolean;
  readonly message: string;
  /**
   * H-2 SECURITY. Why a save did not happen, in the closed vocabulary the tool
   * layer maps to failure codes. `not_authorized` / `stale_recipe` mean the USER
   * did not authorize saving THIS recipe in the CURRENT turn; the vault was NOT
   * written. `mixed_working_copy` means nutrition was applied but unrelated
   * pending changes are present, so automatic persistence was withheld.
   * Optional for compatibility with earlier bounded outcomes.
   */
  readonly reason_code?:
    | 'not_authorized'
    | 'stale_recipe'
    | 'stale_vault'
    | 'nothing_unsaved'
    | 'no_owner'
    | 'write_failed'
    | 'import_review_required'
    | 'choice_required'
    | 'recipe_author_mismatch'
    | 'recipe_author_unverified'
    | 'mixed_working_copy'
  | 'correction_not_authorized'
    | 'correction_requires_apply'
    | 'stale_nutrition_operation';
}

/** One line corrected by the deterministic nutrition-correction operation. */
export interface ShisoNutritionCorrectionApplied {
  readonly line_ref: string;
  readonly label: string;
  /** Authenticated evidence, e.g. `Chicken breast, … · 1 cup, diced = 135 g`. */
  readonly description: string;
}

/** One line the correction operation could not resolve, with the reason. */
export interface ShisoNutritionCorrectionUnresolved {
  readonly line_ref: string;
  readonly label: string;
  readonly reason: string;
}

export interface ShisoNutritionCorrectionsOutcome {
  readonly ok: boolean;
  /**
   * H-2N: corrections whose line was VERIFIED resolved in the authoritative
   * post-operation projection. A correction is never listed here merely because
   * its action executed.
   */
  readonly applied: readonly ShisoNutritionCorrectionApplied[];
  /** Corrections that did NOT resolve; never reported as applied. */
  readonly failed?: readonly ShisoNutritionCorrectionUnresolved[];
  /** Previously resolved lines the operation would have regressed (refused). */
  readonly regressed?: readonly {
    readonly line_ref: string;
    readonly label: string;
    readonly reason: string;
  }[];
  /** Line-level changes between the before and after authoritative states. */
  readonly changes?: readonly {
    readonly line_ref: string;
    readonly label: string;
    readonly change: string;
    readonly before_status: string;
    readonly after_status: string;
  }[];
  readonly unresolved: readonly ShisoNutritionCorrectionUnresolved[];
  readonly summary: string;
  /** Authoritative BEFORE counts (the state the user was looking at). */
  readonly before_resolved_count?: number;
  readonly before_total_count?: number;
  /** Post-operation deterministic coverage of the working review. */
  readonly resolved_count: number;
  readonly total_count: number;
  readonly recalculation: 'complete' | 'partial' | 'absent';
  readonly working_unsaved: boolean;
}

/** Result of one authenticated USDA source/portion promotion. */
export interface ShisoNutritionSourceSelectionOutcome {
  readonly ok: boolean;
  readonly line_ref: string;
  readonly fdc_id?: number;
  readonly description?: string;
  readonly resolved_grams?: number;
  readonly portion?: string;
  /** Disclosed edible-yield assumption actually applied by the application. */
  readonly edible_yield?: {
    readonly purchased_grams: number;
    readonly yield_percent: number;
    readonly edible_grams: number;
    readonly basis: 'shiso_estimate' | 'authenticated_source';
    readonly rationale: string;
  };
  /** True only when the working selection actually changed. */
  readonly changed?: boolean;
  readonly summary: string;
  readonly recalculation: 'complete' | 'partial' | 'absent';
  readonly working_unsaved: boolean;
  readonly code?: string;
}

/** ASA-06 result of one validated cooking-retention adjustment. */
export interface ShisoCookingAdjustmentOutcome {
  readonly ok: boolean;
  readonly line_ref: string;
  readonly decision?: 'retained_percent' | 'discarded' | 'unresolved';
  readonly source_grams?: number;
  readonly retention_percent?: number | null;
  readonly consumed_grams?: number | null;
  readonly basis?: 'owner_measurement' | 'authenticated_reference' | 'sourced_reference' | 'shiso_estimate';
  readonly rationale?: string;
  readonly limitations?: string;
  readonly summary: string;
  readonly recalculation: 'complete' | 'partial' | 'absent';
  readonly working_unsaved: boolean;
  readonly code?: string;
}

export interface ShisoCookingBatchProposal {
  readonly line_ref: string;
  readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
  readonly retention_percent?: number | null;
  readonly rationale: string;
  readonly limitations?: string;
}

export interface ShisoCookingBatchApplied {
  readonly line_ref: string;
  /** Authored ingredient text for user-facing summaries; never an internal id. */
  readonly label?: string;
  readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
  readonly source_grams: number;
  readonly retention_percent: number | null;
  readonly consumed_grams: number | null;
  readonly basis?: 'owner_measurement' | 'authenticated_reference' | 'sourced_reference' | 'shiso_estimate';
  readonly rationale: string;
  readonly limitations?: string;
}

/** ASA-06-L2 atomic cooking-adjustment batch result from the live owner. */
export interface ShisoCookingBatchOutcome {
  readonly ok: boolean;
  readonly applied: readonly ShisoCookingBatchApplied[];
  readonly rejected?: readonly { readonly line_ref: string; readonly reason: string }[];
  readonly summary: string;
  readonly recalculation: 'complete' | 'partial' | 'absent';
  readonly working_unsaved: boolean;
  readonly code?: string;
}

/** ASA-06-F1. Bounded cooking-retention proposal returned to SHISO continuation. */
export interface ShisoCookingRetentionProposal {
  readonly line_ref: string;
  readonly decision: 'no_adjustment' | 'retained_percent' | 'discarded' | 'unresolved';
  readonly retention_percent: number | null;
  readonly rationale: string;
  readonly limitations?: string;
}

export interface ShisoCookingRetentionProposalOutcome {
  readonly ok: boolean;
  readonly proposals?: readonly ShisoCookingRetentionProposal[];
  readonly message: string;
  readonly aiAttempted: boolean;
  readonly code?: string;
}

/** One exact affirmative correction intent derived from the current user turn. */
export interface ShisoNutritionCorrectionIntent {
  readonly line_ref: string;
  readonly before_text: string;
  readonly after_text: string;
}

/** Result of one trusted nutrition-specific ingredient-line correction. */
export interface ShisoNutritionIngredientCorrectionOutcome {
  readonly ok: boolean;
  readonly line_ref: string;
  readonly before_text?: string;
  readonly after_text?: string;
  readonly summary: string;
  readonly recalculation: 'complete' | 'partial' | 'absent';
  readonly working_unsaved: boolean;
  readonly operation_id?: string;
  readonly code?: string;
}

// ---------------------------------------------------------------------------
// Observations returned to the model. Bounded, verified, and free of authority.
// ---------------------------------------------------------------------------

/**
 * ACI-04. One verified research finding. `verification` is only ever
 * `inspected_source`: the server retrieved the cited page and found the exact
 * quote. A search-result URL without this verification is not evidence.
 */
export interface ShisoResearchFinding {
  readonly claim: string;
  readonly source_title: string;
  readonly source_url: string;
  readonly quote: string;
  readonly applicability: string;
  readonly confidence: 'low' | 'medium' | 'high';
  readonly kind: 'culinary' | 'food_science' | 'safety' | 'product' | 'tradition';
  readonly safety_basis: 'authoritative_guidance' | 'general_practice' | 'uncertain' | 'not_applicable';
  readonly verification: 'inspected_source';
}

/** Bounded application result of `research_culinary`. Read-only evidence. */
export interface ShisoCulinaryResearchOutcome {
  readonly request_version: string;
  readonly question: string;
  readonly findings: readonly ShisoResearchFinding[];
  readonly sources: readonly { readonly title: string; readonly url: string }[];
  readonly skipped_sources: readonly { readonly url: string; readonly reason: string }[];
  readonly queries: readonly string[];
  readonly guardian: {
    /** `clear` means no specific caution was found, never a safety certification. */
    readonly outcome: 'clear' | 'caution' | 'not_applicable';
    /** Mandatory caveats. A safety result always carries a non-certification note. */
    readonly notes: readonly string[];
  };
  readonly limitations: readonly string[];
  readonly unresolved_aspects: readonly string[];
  readonly conflicts: readonly string[];
  readonly partial: boolean;
  readonly cancelled: boolean;
  readonly research_route: { readonly provider: string; readonly model: string };
}

/** Client-visible result of one research capability call. */
export type ShisoCulinaryResearchResult =
  | ({ readonly ok: true } & ShisoCulinaryResearchOutcome)
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly question?: string;
    };

/** KCI-01. One provider-cited recipe search candidate. Never a verified recipe. */
export interface ShisoRecipeDiscoveryCandidate {
  readonly candidate_id: string;
  readonly url: string;
  readonly title: string;
  readonly source_name: string;
  readonly selection_note?: string;
  readonly verification: 'provider_search_candidate';
}

/** Bounded application result of `discover_recipes`. Candidates are leads only. */
export interface ShisoRecipeDiscoveryOutcome {
  readonly request_version: string;
  readonly query: string;
  readonly candidates: readonly ShisoRecipeDiscoveryCandidate[];
  readonly queries: readonly string[];
  readonly limitations: readonly string[];
  readonly partial: boolean;
  readonly cancelled: boolean;
  readonly search_attempted: true;
  readonly ai_attempted: true;
  /** Echo of the application-derived owner author constraint, when present. */
  readonly requested_author?: string;
  readonly discovery_route: { readonly provider: string; readonly model: string };
}

/** Client-visible result of one recipe discovery capability call. */
export type ShisoRecipeDiscoveryResult =
  | ({ readonly ok: true } & ShisoRecipeDiscoveryOutcome)
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly query?: string;
    };

/** KCI-01. One bounded alternative-option projection in an import observation. */
export interface ShisoRecipeImportChoiceOptionView {
  readonly label: string;
  readonly ingredient_count: number;
}

/** KCI-01. One authored ingredient alternative group awaiting an explicit choice. */
export interface ShisoRecipeImportChoiceView {
  readonly label: string;
  readonly options: readonly ShisoRecipeImportChoiceOptionView[];
}

/** Application-owned outcome of `import_recipe`. Import never implies save. */
export interface ShisoRecipeImportOutcome {
  readonly ok: boolean;
  readonly status: 'imported' | 'incomplete' | 'rejected' | 'cancelled' | 'failed';
  readonly code?: string;
  readonly message: string;
  readonly working_recipe_id?: string;
  readonly candidate_id?: string;
  readonly source_url?: string;
  readonly source_attribution?: string;
  readonly title?: string;
  readonly yield_label?: string;
  readonly servings?: number | null;
  readonly ingredient_count?: number;
  readonly step_count?: number;
  readonly extraction_status?: 'complete' | 'incomplete';
  readonly extraction_issues?: readonly string[];
  readonly ingredient_choices?: readonly ShisoRecipeImportChoiceView[];
  readonly requires_review?: boolean;
  readonly requires_choices?: boolean;
  readonly requested_author?: string;
  readonly extracted_author?: string;
  readonly author_verification?: ShisoAuthorIdentityStatus;
  readonly saved: false;
}

/** ACI-05. One resolved (or unresolved) planner slot. */
export interface ShisoKitchenSlotView {
  readonly day: ShisoKitchenDay;
  readonly meal: ShisoKitchenMeal;
  readonly recipe_id?: string;
  readonly recipe_title: string;
  readonly servings?: number;
  readonly resolved: boolean;
}

/** ACI-05-F2-R2. Application-normalized kitchen task awaiting owner approval. */
export interface ShisoKitchenTaskTimer {
  readonly action: 'start' | 'pause' | 'resume' | 'cancel';
  readonly label?: string;
  readonly minutes?: number;
  readonly recipe_title?: string;
  readonly semantic_key?: string;
  readonly timer_id?: string;
  /** Application-derived readable target for the approval summary. */
  readonly timer_label?: string;
  readonly timer_recipe_title?: string;
}

export interface ShisoKitchenTask {
  readonly plan_revision: string;
  readonly shopping_revision: string;
  readonly plan_edits: readonly ShisoMealPlanEditArgs[];
  /** Application-only marker: canonical plan recipe/command identity was positively verified as unique and matching the proposed ID for this instruction. */
  readonly plan_recipe_title_ambiguous?: boolean;
  readonly shopping?: {
    readonly already_have?: readonly string[];
    readonly extra_items?: readonly ShisoShoppingExtraItem[];
  };
  readonly cooking?: {
    readonly recipe_id: string;
    readonly recipe_title: string;
    readonly servings: number;
  };
  readonly timers: readonly ShisoKitchenTaskTimer[];
}

/** ACI-05. Bounded recipe index entry for planning. */
export interface ShisoKitchenRecipeView {
  readonly id: string;
  readonly title: string;
  readonly servings?: number;
  readonly category?: string;
  readonly tags: readonly string[];
}

/** ACI-05. One bounded shopping item. */
export interface ShisoKitchenShoppingItemView {
  readonly category: string;
  readonly text: string;
  readonly checked: boolean;
}

/** ACI-05. One bounded timer receipt/view. */
export interface ShisoTimerView {
  readonly id: string;
  readonly label: string;
  readonly recipe_title: string;
  readonly total_seconds: number;
  readonly remaining_seconds: number;
  readonly running: boolean;
  readonly ends_at?: number;
  readonly semantic_key?: string;
}

export interface ShisoKitchenContextOutcome {
  readonly plan_revision: string;
  readonly shopping_revision: string;
  readonly meal_plan: readonly ShisoKitchenSlotView[];
  readonly recipes: readonly ShisoKitchenRecipeView[];
  readonly recipe_count: number;
  readonly shopping: readonly ShisoKitchenShoppingItemView[];
  /** Actual total shopping-list entries in the live owner (may exceed the bounded read). */
  readonly shopping_total?: number;
  /** Entries returned by this bounded kitchen-context read. */
  readonly shopping_returned?: number;
  /** True when shopping_total exceeds the bounded read / returned entries. */
  readonly shopping_truncated?: boolean;
  readonly cooking: { readonly recipe_id: string; readonly recipe_title: string; readonly servings: number } | null;
  readonly timers: readonly ShisoTimerView[];
  readonly vault: { readonly connected: boolean; readonly writable: boolean };
}

export interface ShisoMealPlanUpdateSuccess {
  readonly ok: true;
  readonly summary: string;
  readonly applied: readonly {
    readonly day: ShisoKitchenDay;
    readonly meal: ShisoKitchenMeal;
    readonly action: 'set' | 'removed';
    readonly recipe_id?: string;
    readonly recipe_title?: string;
    readonly servings?: number;
  }[];
  readonly failed: readonly {
    readonly day: ShisoKitchenDay;
    readonly meal: ShisoKitchenMeal;
    readonly reason: string;
  }[];
  readonly meal_plan: readonly ShisoKitchenSlotView[];
  readonly plan_revision: string;
  readonly shopping_revision: string;
  readonly partial: boolean;
  /** True when an existing generated shopping list still reflects the old plan. */
  readonly shopping_needs_refresh: boolean;
  /** True when another mutation changed the live state before this receipt returned. */
  readonly superseded: boolean;
  readonly persisted: boolean;
  readonly persistence: 'vault' | 'local_only' | 'failed';
}

export interface ShisoMealPlanUpdateFailure {
  readonly ok: false;
  readonly code: 'stale_meal_plan' | 'meal_plan_rejected' | 'kitchen_unavailable';
  readonly message: string;
  readonly plan_revision?: string;
}

export type ShisoMealPlanUpdateOutcome = ShisoMealPlanUpdateSuccess | ShisoMealPlanUpdateFailure;

export interface ShisoShoppingSuccess {
  readonly ok: true;
  readonly summary: string;
  readonly added: readonly { readonly text: string; readonly category: string }[];
  readonly combined: readonly { readonly text: string; readonly category: string; readonly from: readonly string[] }[];
  readonly preserved_categories: number;
  readonly skipped: readonly { readonly text: string; readonly reason: string }[];
  readonly ambiguous: readonly { readonly ingredient: string; readonly reason: string }[];
  readonly shopping: readonly ShisoKitchenShoppingItemView[];
  readonly shopping_total?: number;
  readonly shopping_returned?: number;
  readonly shopping_truncated?: boolean;
  readonly shopping_revision: string;
  readonly plan_revision: string;
  readonly partial: boolean;
  /** True when another mutation changed the live state before this receipt returned. */
  readonly superseded: boolean;
  readonly persisted: boolean;
  readonly persistence: 'vault' | 'local_only' | 'failed';
}

export interface ShishoShoppingFailure {
  readonly ok: false;
  readonly code: 'stale_meal_plan' | 'stale_shopping_list' | 'no_planned_meals' | 'shopping_rejected' | 'kitchen_unavailable';
  readonly message: string;
  readonly plan_revision?: string;
  readonly shopping_revision?: string;
}

export type ShisoShoppingOutcome = ShisoShoppingSuccess | ShishoShoppingFailure;

export interface ShisoCookingSuccess {
  readonly ok: true;
  readonly summary: string;
  readonly opened: true;
  readonly recipe_id: string;
  readonly recipe_title: string;
  readonly servings: number;
}

export interface ShisoCookingFailure {
  readonly ok: false;
  readonly code: 'recipe_not_found' | 'recipe_ambiguous' | 'servings_invalid' | 'cooking_unavailable';
  readonly message: string;
}

export type ShisoCookingOutcome = ShisoCookingSuccess | ShisoCookingFailure;

export interface ShisoTimerSuccess {
  readonly ok: true;
  readonly summary: string;
  readonly action: 'list' | 'start' | 'pause' | 'resume' | 'cancel';
  readonly timer?: ShisoTimerView;
  readonly timers?: readonly ShisoTimerView[];
  readonly cancelled_timer_id?: string;
}

export interface ShisoTimerFailure {
  readonly ok: false;
  readonly code: 'timer_not_found' | 'invalid_timer' | 'timer_unavailable';
  readonly message: string;
}

export type ShisoTimerOutcome = ShisoTimerSuccess | ShisoTimerFailure;

export interface ShisoObservationOk {
  readonly ok: true;
  readonly tool: ShisoToolName;
  readonly summary: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface ShisoObservationFail {
  readonly ok: false;
  readonly tool: ShisoToolName;
  readonly code: ShisoObservationFailureCode;
  readonly message: string;
}

export type ShisoObservation = ShisoObservationOk | ShisoObservationFail;

export type ShisoObservationFailureCode =
  | 'invalid_request'
  | 'invalid_arguments'
  | 'operation_prohibited'
  | 'vault_unavailable'
  | 'vault_recipe_not_found'
  | 'vault_selection_rejected'
  | 'investigation_cancelled'
  | 'vault_changed'
  | 'vault_read_failed'
  | 'no_active_recipe'
  | 'no_nutrition_review'
  | 'unknown_line_ref'
  | 'catalog_search_empty'
  | 'record_not_found'
  | 'no_usable_portion'
  | 'budget_exhausted'
  | 'no_analysis_owner'
  | 'analysis_unavailable'
  | 'review_not_initialized'
  | 'stale_recipe'
  | 'invalid_selection'
  | 'explicit_choice_required'
  | 'edible_basis_required'
  | 'selection_rejected'
  // H-2 editing capabilities. `no_edit_owner` / `no_save_owner` mean the
  // application surface that owns the working state is not mounted, so Shiso
  // must say so rather than pretend a change happened.
  | 'no_edit_owner'
  | 'edit_rejected'
  | 'no_correction_owner'
  | 'correction_rejected'
  | 'mixed_working_copy'
  | 'correction_not_authorized'
    | 'correction_requires_apply'
  | 'no_save_owner'
  | 'save_unavailable'
  // ACI-04 research is unavailable or returned no verifiable claim. The model
  // must not convert a search lead into evidence.
  | 'research_unavailable'
  | 'research_not_verified'
  // KCI-01 recipe discovery/import. Unavailable means no provider/surface
  // capability; no fabricated candidate, fallback provider or Vault save.
  | 'recipe_discovery_unavailable'
  | 'no_recipe_candidates'
  | 'recipe_import_unavailable'
  | 'recipe_import_rejected'
  | 'recipe_source_blocked'
  | 'recipe_source_unavailable'
  | 'recipe_source_unsupported'
  | 'recipe_provider_failure'
  | 'incomplete_extraction'
  | 'recipe_url_not_authorized'
  | 'candidate_not_found'
  | 'existing_working_recipe'
  | 'import_review_required'
  | 'recipe_author_mismatch'
  | 'recipe_author_unverified'
  // ACI-05 kitchen coordination. Each failure is precise so the model can
  // recover without inventing plan/shopping/timer state.
  | 'kitchen_unavailable'
  | 'kitchen_not_authorized'
  | 'kitchen_approval_required'
  | 'kitchen_task_failed'
  | 'meal_plan_rejected'
  | 'stale_meal_plan'
  | 'shopping_rejected'
  | 'stale_shopping_list'
  | 'no_planned_meals'
  | 'cooking_unavailable'
  | 'recipe_not_found'
  | 'recipe_ambiguous'
  | 'servings_invalid'
  | 'timer_unavailable'
  | 'timer_not_found'
  | 'invalid_timer'
  // H-2 SECURITY: the user did not authorize saving the current recipe in the
  // current turn (or the authorization belonged to a different recipe). No
  // vault write occurred; Shiso must ask for the explicit instruction.
  | 'save_not_authorized'
  // ASA-04 image atelier: target resolution, authorization, and localization
  // failures are precise so SHISO never invents generation/download results.
  | 'image_task_rejected'
  | 'image_localization_declined'
  | 'image_localization_unavailable'
  | 'unsupported';

// ---------------------------------------------------------------------------
// Nutrition correction proposals
//
// A proposal is a REQUEST. It is never an acceptance, and the model can never
// author one that the application will accept: `validateShisoProposal` re-checks
// every referenced identity against live state before confirmation is offered.
// ---------------------------------------------------------------------------

/**
 * The ACTIONABLE outcome vocabulary.
 *
 * `verified_household_conversion` was previously listed here, but no producer
 * creates it and the server parser drops it: advertising an executable proposal
 * that can never be produced or confirmed is a false capability claim (audit
 * F-1). Household evidence is still INSPECTABLE and EXPLAINABLE through
 * `investigate_ingredient_amount`, which reports authenticated household and
 * count-portion evidence without claiming to apply it.
 */
export type ShisoProposalOutcome =
  | 'verified_alternative_match'
  | 'verified_available_portion'
  | 'clarification_required'
  | 'user_weight_recommended'
  | 'no_trustworthy_resolution';

export interface ShisoProposalBase {
  readonly line_ref: string;
  readonly ingredient_label: string;
  readonly outcome: ShisoProposalOutcome;
  /** Plain-language reasoning shown to the user. Never asserted as fact. */
  readonly explanation: string;
  /** What SHISO needs from the user when the outcome needs input. */
  readonly question: string | null;
}

export interface ShisoMatchProposal extends ShisoProposalBase {
  readonly outcome: 'verified_alternative_match';
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly review_digest: string;
}

export interface ShisoPortionProposal extends ShisoProposalBase {
  readonly outcome: 'verified_available_portion';
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly portion_index: number;
  readonly gram_weight: number;
  readonly measure: string;
}

export interface ShisoUserWeightProposal extends ShisoProposalBase {
  readonly outcome: 'user_weight_recommended';
}

export type ShisoProposal =
  | ShisoMatchProposal
  | ShisoPortionProposal
  | ShisoUserWeightProposal
  | (ShisoProposalBase & { readonly outcome: 'clarification_required' | 'no_trustworthy_resolution' });

/**
 * A proposal as the UI holds it: the model's content plus the identities it was
 * raised under. Confirmation revalidates EVERY identity here against live state,
 * so switching recipes or re-analyzing makes it fail closed.
 */
export interface ShisoBoundProposal {
  readonly proposal_id: string;
  readonly proposal_version: string;
  readonly recipe_key: string;
  readonly session_identity: string;
  readonly catalog_digest: string;
  readonly bundle_release: string;
  readonly proposal: ShisoProposal;
}

// ---------------------------------------------------------------------------
// The model-facing response schema
// ---------------------------------------------------------------------------

export type ShisoModelDecision =
  | { readonly kind: 'reply'; readonly text: string; readonly task_intent?: ShisoTaskIntent }
  | { readonly kind: 'tool_request'; readonly tool: ShisoToolName; readonly args: ShisoToolArgs; readonly task_intent?: ShisoTaskIntent };

/** Closed JSON schema handed to the provider for its structured decision. */
export const SHISO_DECISION_SCHEMA: Readonly<Record<string, unknown>> = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['kind'],
  properties: {
    kind: { type: 'string', enum: ['reply', 'tool_request'] },
    text: { type: 'string' },
    // TKC-NSR-01-F1: semantic classification of the current message against
    // the application-bound active task, if one was supplied. It grants no
    // authority; the browser independently validates the bound task context.
    task_intent: { type: 'string', enum: ['continue_active_task', 'new_task', 'cancel_active_task'] },
    tool: {
      type: 'string',
      enum: [...SHISO_TOOL_NAMES],
    },
    args: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string' },
        field: { type: 'string', enum: ['all', 'title', 'ingredient', 'category', 'metadata'] },
        limit: { type: 'integer' },
        instruction_offset: { type: 'integer' },
        instruction_limit: { type: 'integer' },
        fdc_id: { type: 'integer' },
        portion_index: { type: 'integer' },
        edible_yield_percent: { type: 'number' },
        edible_yield_rationale: { type: 'string', maxLength: 240 },
        decision: { type: 'string', enum: ['retained_percent', 'discarded', 'unresolved'] },
        retention_percent: { type: 'number' },
        rationale: { type: 'string', maxLength: 240 },
        limitations: { type: 'string', maxLength: 240 },
        recipe_id: { type: 'string' },
        // CKI-01 bounded composite Vault investigation.
        mode: { type: 'string', enum: ['compare', 'similar', 'shared'] },
        source_recipe_id: { type: 'string', maxLength: 240 },
        line_ref: { type: 'string' },
        cursor: { type: 'string' },
        // ACI-04 bounded research request. The tool returns evidence only; it
        // has no edit/save fields and no recipe/Vault payload.
        question: { type: 'string', maxLength: 800 },
        aspects: { type: 'array', maxItems: 3, items: { type: 'string', maxLength: 200 } },
        context: { type: 'string', maxLength: 600 },
        // KCI-01 bounded recipe discovery / import. Candidate ids come only
        // from an application discovery observation; a direct URL must be
        // owner-supplied. No title/author/save fields are accepted.
        max_results: { type: 'integer', minimum: 1, maximum: 5 },
        candidate_id: { type: 'string', maxLength: 200 },
        url: { type: 'string', maxLength: 2048 },
        // ACI-05 kitchen coordination. Revisions are application-produced
        // digests; the user's scoped request authorizes the batch, not the model.
        expected_revision: { type: 'string', maxLength: 80 },
        expected_plan_revision: { type: 'string', maxLength: 80 },
        expected_shopping_revision: { type: 'string', maxLength: 80 },
        plan_edits: {
          type: 'array',
          maxItems: 14,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['day', 'meal'],
            properties: {
              day: { type: 'string', enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] },
              meal: { type: 'string', enum: ['breakfast', 'lunch', 'dinner'] },
              recipe_id: { type: 'string', maxLength: 300 },
              recipe_title: { type: 'string', maxLength: 200 },
              servings: { type: 'integer', minimum: 1, maximum: 100 },
              remove: { type: 'boolean' },
            },
          },
        },
        already_have: { type: 'array', maxItems: 24, items: { type: 'string', maxLength: 120 } },
        extra_items: {
          type: 'array',
          maxItems: 12,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['text'],
            properties: {
              text: { type: 'string', maxLength: 240 },
              category: { type: 'string', maxLength: 80 },
            },
          },
        },
        shopping: {
          type: 'object',
          additionalProperties: false,
          properties: {
            already_have: { type: 'array', maxItems: 24, items: { type: 'string', maxLength: 120 } },
            extra_items: {
              type: 'array',
              maxItems: 12,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['text'],
                properties: {
                  text: { type: 'string', maxLength: 240 },
                  category: { type: 'string', maxLength: 80 },
                },
              },
            },
          },
        },
        cooking: {
          type: 'object',
          additionalProperties: false,
          properties: {
            recipe_id: { type: 'string', maxLength: 300 },
            recipe_title: { type: 'string', maxLength: 200 },
            servings: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
        timers: {
          type: 'array',
          maxItems: 6,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['action'],
            properties: {
              action: { type: 'string', enum: ['start', 'pause', 'resume', 'cancel'] },
              label: { type: 'string', maxLength: 120 },
              minutes: { type: 'number' },
              recipe_title: { type: 'string', maxLength: 200 },
              semantic_key: { type: 'string', maxLength: 200 },
              timer_id: { type: 'string', maxLength: 200 },
            },
          },
        },
        recipe_title: { type: 'string', maxLength: 200 },
        servings: { type: 'integer', minimum: 1, maximum: 100 },
        action: { type: 'string', enum: ['list', 'start', 'pause', 'resume', 'cancel'] },
        label: { type: 'string', maxLength: 120 },
        minutes: { type: 'number', minimum: 0.05, maximum: 1440 },
        timer_id: { type: 'string', maxLength: 200 },
        semantic_key: { type: 'string', maxLength: 200 },
        include_ingredients: { type: 'boolean' },
        statuses: { type: 'array', items: { type: 'string', enum: ['needs_amount', 'needs_match'] } },
        status: { type: 'string', enum: ['all', 'missing', 'broken', 'valid', 'external', 'unknown'] },
        recipe_ids: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string', maxLength: 240 },
        },
        operation: { type: 'string', enum: ['generate', 'replace'] },
        visual_direction: { type: 'string', maxLength: 500 },
        offset: { type: 'integer' },
        // H-2: structured, field-scoped ingredient edits. Each edit names only
        // the fields it changes; unnamed fields are preserved from the authored
        // line. There is deliberately NO free-text "replacement line" field.
        edits: {
          type: 'array',
          maxItems: 12,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['line_ref'],
            properties: {
              line_ref: { type: 'string' },
              new_text: { type: 'string', maxLength: 4096 },
              new_name: { type: 'string', maxLength: 160 },
              new_amount: { type: 'number' },
              new_unit: { type: 'string', maxLength: 24 },
              new_preparation: { type: 'string', maxLength: 160 },
            },
          },
        },
        line_refs: { type: 'array', items: { type: 'string' } },
        // ACI-03: saved-recipe scaling. Adjustments are FINAL absolute values
        // for lines that should not scale linearly; instruction edits are
        // complete corrected step texts, applied deterministically.
        target_servings: { type: 'integer', minimum: 1, maximum: 1000 },
        adjustments: {
          type: 'array',
          maxItems: 24,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['line_ref'],
            properties: {
              line_ref: { type: 'string' },
              new_amount: { type: 'number' },
              new_unit: { type: 'string', maxLength: 24 },
              new_preparation: { type: 'string', maxLength: 160 },
            },
          },
        },
        instruction_edits: {
          type: 'array',
          maxItems: 20,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['step_index', 'new_text'],
            properties: {
              step_index: { type: 'integer', minimum: 0 },
              new_text: { type: 'string', maxLength: 4000 },
            },
          },
        },
        // SCR-01: exact structured handoff of a recipe agreed in conversation.
        // Same GeneratedRecipeDraft fields as the existing creation engine.
        draft: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'ingredients', 'steps'],
          properties: {
            title: { type: 'string', maxLength: 120 },
            description: { type: 'string', maxLength: 500 },
            servings: { type: 'integer', minimum: 1, maximum: 100 },
            prepTime: { type: 'string', maxLength: 40 },
            cookTime: { type: 'string', maxLength: 40 },
            totalTime: { type: 'string', maxLength: 40 },
            ingredients: {
              type: 'array',
              minItems: 1,
              maxItems: 60,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['name'],
                properties: {
                  amount: { type: 'number' },
                  unit: { type: 'string', maxLength: 20 },
                  name: { type: 'string', maxLength: 240 },
                  preparation: { type: 'string', maxLength: 240 },
                  optional: { type: 'boolean' },
                },
              },
            },
            steps: {
              type: 'array',
              minItems: 1,
              maxItems: 60,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['text'],
                properties: {
                  text: { type: 'string', maxLength: 2000 },
                  timerMinutes: { type: 'number' },
                },
              },
            },
            tags: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 40 } },
            cuisine: { type: 'string', maxLength: 60 },
            course: { type: 'string', maxLength: 60 },
            difficulty: { type: 'string', enum: ['Easy', 'Medium', 'Hard'] },
            notes: { type: 'string', maxLength: 2000 },
          },
        },
        // NUT-INTEL-01-F1: the replacement authored ingredient text. The
        // application captures the exact old text and line identity itself.
        corrected_text: { type: 'string' },
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Wire contracts
// ---------------------------------------------------------------------------

/**
 * One verified capability result retained for the rest of the conversation.
 *
 * Audit H-1: the turn loop used to keep a SINGLE observation slot, so each new
 * tool result erased the previous one and a budget-exhausted turn reported "here
 * is what I found so far" with nothing found. Findings are now ACCUMULATED,
 * bounded, and carried forward so a turn can finish on real evidence and a later
 * turn can genuinely continue instead of restarting.
 *
 * Only the bounded `summary` is retained — never a whole payload — so this stays
 * small, and every entry is a string the APPLICATION produced, never model prose.
 */
export interface ShisoCollectedFinding {
  readonly tool: ShisoToolName;
  readonly ok: boolean;
  readonly summary: string;
}

export interface ShisoTurnRequestBody {
  readonly turn_version: string;
  readonly user_message: string;
  readonly history: readonly ShisoConversationMessage[];
  /** Bounded older-turn continuation context. */
  readonly continuation?: ShisoConversationContinuation;
  /**
   * Read-only capability availability supplied by the application surface.
   * Informational only: the browser still enforces every capability. It lets
   * the model choose from tools that are actually mounted instead of guessing.
   */
  readonly available_tools?: readonly ShisoToolName[];
  readonly context: ShisoConversationContext;
  /** Present only when answering a previous tool request. */
  readonly observation?: ShisoObservation;
  /**
   * Bounded, already-collected findings the model may report from without
   * spending another tool call. Application-produced strings only.
   */
  readonly collected?: readonly ShisoCollectedFinding[];
  /**
   * Application-produced, bounded recipe facts retrieved from the active Vault
   * during this turn. It keeps a multi-recipe task from losing the first
   * recipe's ingredients, measurements, timings and instructions after a later
   * tool call. It is untrusted display/evidence data, never authority.
   */
  readonly task_evidence?: string;
  /**
   * Set by the client on the last request of a turn, once no further tool call
   * is affordable. The model MUST answer with what it has; requesting another
   * tool is refused rather than looping.
   */
  readonly finalize?: boolean;
  /**
   * Cumulative turn counters. They are a UX/spend bound, not an adversarial
   * billing boundary: this transport is stateless and the browser supplies the
   * cumulative values. The server still enforces the per-request ceilings, the
   * browser repeats the same checks, and the research HTTP route has its own
   * independent per-IP rate limit (`shisoResearchRateLimiter`, 12/min by
   * default). Provider plan limits add a further independent bound. A future
   * stateful turn token would make the cumulative count authoritative.
   */
  readonly model_invocations_used: number;
  readonly tool_calls_used: number;
  /** Every research tool request granted this turn, including failed attempts. */
  readonly research_calls_used?: number;
  /**
   * ASA-02-F1: server-minted objective-turn execution lease. Sent back on each
   * subsequent decision so cumulative physical attempts and the absolute
   * deadline cannot reset between decisions.
   */
  readonly execution_turn_id?: string;
}

/**
 * The result the Advanced Nutrition OWNER reports back after running its own
 * deterministic analysis.
 *
 * It lives in the CORE contract, not in the application layer, because it is a
 * port: the UI registers the implementation and the capability reads the result.
 * Keeping it here means the Advanced Nutrition UI depends only on core, which is
 * the dependency direction the isolation tests enforce.
 *
 * Every number is produced by the existing analyzer and calculator. Shiso never
 * computes or estimates any of them.
 */
export interface ShisoAnalysisOutcome {
  readonly ok: boolean;
  /** True when the owner ran the analysis; false when it could not. */
  readonly analyzed: boolean;
  readonly summary: string;
  readonly matched: number;
  readonly needs_amount: number;
  readonly needs_match: number;
  readonly total_lines: number;
  /** The line references still unresolved after the analysis ran. */
  readonly unresolved_line_refs: readonly string[];
  /** True when the deterministic preview is complete, partial, or absent. */
  readonly preview_state: 'complete' | 'partial' | 'absent';
  readonly message?: string;
}

/**
 * Why a turn could not complete. Audit H-1: every provider failure previously
 * collapsed into one "provider unavailable" string, which told Sid nothing and
 * hid the fact that his failure was a TIMEOUT rather than a quota or a
 * credential problem.
 *
 * These are deliberately coarse and non-sensitive. No status code, provider
 * name, model id, key, token or raw provider body is ever carried to the client.
 */
export type ShisoTurnFailureCode =
  | 'invalid_request'
  | 'budget_exhausted'
  | 'rate_limited'
  | 'quota_exhausted'
  | 'provider_timeout'
  | 'provider_unavailable'
  | 'provider_network_error'
  | 'provider_error'
  | 'credentials_missing'
  | 'no_capability_available'
  | 'provider_invalid_response'
  | 'cancelled'
  | 'internal_error';

export type ShisoTurnResponse =
  | {
      readonly ok: true;
      readonly kind: 'reply';
      readonly text: string;
      readonly task_intent?: ShisoTaskIntent;
      readonly proposals: readonly ShisoProposal[];
      readonly model_invocations_used: number;
      readonly tool_calls_used: number;
      readonly research_calls_used?: number;
      /** ASA-02: physical provider invocations for this decision (diagnostic only). */
      readonly aiAttempts?: number;
      /** Selected provider/model that produced this decision (non-secret provenance). */
      readonly provider_id?: string;
      readonly model?: string;
      readonly execution_turn_id?: string;
      readonly execution_attempts_remaining?: number;
      readonly execution_deadline_at?: number;
    }
  | {
      readonly ok: true;
      readonly kind: 'tool_request';
      readonly tool: ShisoToolName;
      readonly args: ShisoToolArgs;
      readonly task_intent?: ShisoTaskIntent;
      readonly model_invocations_used: number;
      readonly tool_calls_used: number;
      readonly research_calls_used?: number;
      readonly aiAttempts?: number;
      /** Selected provider/model that produced this decision (non-secret provenance). */
      readonly provider_id?: string;
      readonly model?: string;
      readonly execution_turn_id?: string;
      readonly execution_attempts_remaining?: number;
      readonly execution_deadline_at?: number;
    }
  | {
      readonly ok: false;
      readonly code: ShisoTurnFailureCode;
      readonly message: string;
      /** True when a provider request was actually attempted. */
      readonly aiAttempted: boolean;
      /** ASA-02: physical provider invocations (diagnostic only). */
      readonly aiAttempts?: number;
      /** Selected provider/model that produced this decision (non-secret provenance). */
      readonly provider_id?: string;
      readonly model?: string;
      readonly execution_turn_id?: string;
      readonly execution_attempts_remaining?: number;
      readonly execution_deadline_at?: number;
    };
