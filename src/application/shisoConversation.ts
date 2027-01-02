/**
 * The Kitchen Codex — SHISO conversation orchestration (browser side).
 *
 * This is the bounded turn loop. One user message becomes:
 *
 *   user message
 *     -> POST /api/shiso/turn
 *     -> server asks the selected model what to do
 *     -> tool_request?  execute the capability HERE, against real authority
 *     -> POST the observation back
 *     -> ...bounded... -> reply (+ proposals the user can inspect)
 *
 * Budgets are carried in the request and re-checked HERE as well as on the
 * server, because the browser is the authority boundary: a server that asked for
 * one more step than allowed still gets refused.
 *
 * A proposal is NEVER accepted here. It is bound to the recipe key, session
 * identity and catalog digest it was raised under, and confirmation revalidates
 * all three against live state before the existing authoritative transition runs.
 */

import {
  SHISO_CONVERSATION_VERSION,
  SHISO_ENDPOINT,
  SHISO_LIMITS,
  SHISO_PROPOSAL_VERSION,
  SHISO_TURN_CONTRACT_VERSION,
  type ShisoActiveTaskContinuation,
  type ShisoBoundProposal,
  type ShisoCollectedFinding,
  type ShisoConversationContext,
  type ShisoConversationContinuation,
  type ShisoConversationMessage,
  type ShisoObservation,
  type ShisoProposal,
  type ShisoToolArgs,
  type ShisoToolName,
  type ShisoTaskIntent,
  type ShisoTurnRequestBody,
  type ShisoTurnResponse,
} from '../core/shiso/protocol';

import type { NetworkAdapter, NetworkRequestOptions, NetworkResponse } from './adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from './aiSelection';
import {
  checkNutritionExecutionAuthority,
  executeShisoTool,
  nutritionContinuationPending,
  type ShisoToolContext,
} from './shisoTools';
import {
  isNutritionTaskTool,
  nutritionTaskPendingSummary,
  sameNutritionTaskBinding,
  type ShisoNutritionTaskBinding,
  type ShisoNutritionTaskLiveContext,
} from '../core/shiso/nutritionTaskContinuity';
import {
  authorityCoversNutritionScopes,
  createNutritionExecutionAuthority,
  isNutritionExecutionStateChangingTool,
  requiredNutritionExecutionScopes,
  sameNutritionExecutionIdentity,
  sameNutritionExecutionRevision,
  SHISO_NUTRITION_APPLY_SCOPES,
  SHISO_NUTRITION_CORRECT_SCOPES,
  SHISO_NUTRITION_FULL_TASK_SCOPES,
  SHISO_NUTRITION_READ_SCOPES,
  type ShisoNutritionExecutionAuthority,
  type ShisoNutritionExecutionSource,
  type ShisoNutritionOperationScope,
} from '../core/shiso/nutritionExecutionAuthority';
import { classifyNutritionOperationRequest } from '../core/shiso/creationIntent';
import { executeKitchenTask } from './shisoKitchenTask';
import {
  autonomousScopesForTask,
  classifyKitchenTurnAuthority,
  turnAuthorizesKitchenTask,
  turnForbidsKitchenTask,
} from '../core/shiso/kitchenAuthority';
import { tryCulinaryChoiceContinuation } from './shisoChoiceContinuation';
import {
  captureShisoTaskEvidence,
  createShisoTaskEvidenceStore,
  formatShisoTaskEvidenceGap,
  formatShisoTaskEvidenceLimitation,
  pendingShisoTaskEvidenceGap,
  renderShisoTaskEvidence,
  requestedVaultRelationshipMode,
  renderShisoUserTaskEvidence,
  serializeShisoTaskEvidence,
} from './shisoTaskEvidence';
import { planDeterministicIngredientEdit } from '../core/shiso/deterministicEdit';
import { classifySaveIntent } from '../core/shiso/saveAuthorization';
import {
  classifyRecipeDiscoveryIntent,
  createRecipeDiscoveryObjective,
  type ShisoRecipeDiscoveryObjective,
} from '../core/shiso/recipeDiscoveryIntent';
import {
  resolveRecipeDiscoveryQuery,
  type ShisoRecipeDiscoveryProgress,
} from '../core/shiso/recipeDiscoveryWorkflow';
import {
  runShisoRecipeDiscoveryWorkflow,
  type ShisoRecipeDiscoveryWorkflowObservation,
  type ShisoRecipeDiscoveryWorkflowOutcome,
} from './shisoRecipeDiscoveryWorkflow';
import {
  classifyTurnRestrictions,
  mergeTurnRestrictions,
  type ShisoTurnRestrictions,
} from '../core/shiso/turnRestrictions';
import {
  sameCookingEvidenceBinding,
  type ShisoCookingEvidenceBinding,
} from '../core/shiso/cookingEvidenceBinding';
import { captureCookingEvidenceFromToolContext } from './shisoCookingEvidence';
import {
  cookingAdvisoryConsumedGrams,
  projectIngredientAlternatives,
  selectDeterministicVolumePortionIndex,
} from '../core/nutritionV2/phase4';
import { parseIngredient } from '../core/nutritionV2/matching/parse';
import {
  selectCookingRetentionCandidateTargets,
  selectEligibleCookingDecisionTargets,
} from './nutritionAiCooking';
import {
  MAX_AI_COOKING_LIMITATIONS_LENGTH,
  MAX_AI_COOKING_LINE_REF_LENGTH,
  MAX_AI_COOKING_RATIONALE_LENGTH,
} from '../core/nutritionV2/aiCookingAdjustment';

let nutritionExecutionAuthoritySequence = 0;

function contextualToolContext(
  ctx: ShisoToolContext,
  overrides: {
    readonly turnRestrictions?: ShisoTurnRestrictions;
    readonly trustedCookingEvidenceBinding?: ShisoCookingEvidenceBinding;
    readonly suppressVaultBackedRecipe?: boolean;
  },
): ShisoToolContext {
  const hasRestrictions = overrides.turnRestrictions !== undefined;
  const hasBinding = overrides.trustedCookingEvidenceBinding !== undefined;
  const prohibitVaultAccess = overrides.turnRestrictions?.prohibitVaultAccess === true;
  const suppressRecipe = overrides.suppressVaultBackedRecipe === true;
  if (!hasRestrictions && !hasBinding && !prohibitVaultAccess && !suppressRecipe) return ctx;
  return new Proxy(ctx, {
    get(target, property, receiver) {
      if (property === 'turnRestrictions' && hasRestrictions) return overrides.turnRestrictions;
      if (property === 'trustedCookingEvidenceBinding' && hasBinding) return overrides.trustedCookingEvidenceBinding;
      // Explicit no-Vault authority: hide the Vault capability and any
      // Vault-backed recipe fallback from every capability in this turn.
      if (property === 'vault' && prohibitVaultAccess) return undefined;
      if (property === 'recipe' && suppressRecipe) return null;
      return Reflect.get(target, property, receiver);
    },
    getOwnPropertyDescriptor(target, property) {
      if (property === 'turnRestrictions' && hasRestrictions) {
        return { value: overrides.turnRestrictions, enumerable: true, configurable: true, writable: false };
      }
      if (property === 'trustedCookingEvidenceBinding' && hasBinding) {
        return { value: overrides.trustedCookingEvidenceBinding, enumerable: true, configurable: true, writable: false };
      }
      if (property === 'vault' && prohibitVaultAccess) {
        return { value: undefined, enumerable: true, configurable: true, writable: false };
      }
      if (property === 'recipe' && suppressRecipe) {
        return { value: null, enumerable: true, configurable: true, writable: false };
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
    ownKeys(target) {
      const keys = Reflect.ownKeys(target);
      if (hasRestrictions && !keys.includes('turnRestrictions')) keys.push('turnRestrictions');
      if (hasBinding && !keys.includes('trustedCookingEvidenceBinding')) keys.push('trustedCookingEvidenceBinding');
      if (prohibitVaultAccess && !keys.includes('vault')) keys.push('vault');
      if (suppressRecipe && !keys.includes('recipe')) keys.push('recipe');
      return keys;
    },
  }) as ShisoToolContext;
}


/**
 * TKC-NSR-01-F3: attaches the positive nutrition execution boundary to the
 * turn's tool context. Every nutrition execution entry point (model tools,
 * deterministic shortcuts, save fallback, explicit Resume/Start actions)
 * receives this proxy and must pass the central permission check.
 */
function withNutritionExecutionBoundary(
  ctx: ShisoToolContext,
  verify: (tool: string) => { readonly ok: boolean; readonly message?: string },
  note: (tool: string, observation: ShisoObservation) => void,
  applicationOrdinarySaveAuthorized?: boolean,
): ShisoToolContext {
  const overrides: Record<string, unknown> = {
    nutritionExecutionBoundary: true,
    verifyNutritionExecution: verify,
    noteNutritionExecution: note,
    ...(applicationOrdinarySaveAuthorized !== undefined
      ? { applicationOrdinarySaveAuthorized }
      : {}),
  };
  return new Proxy(ctx, {
    get(target, property, receiver) {
      if (typeof property === 'string' && Object.prototype.hasOwnProperty.call(overrides, property)) {
        return overrides[property];
      }
      return Reflect.get(target, property, receiver);
    },
    getOwnPropertyDescriptor(target, property) {
      if (typeof property === 'string' && Object.prototype.hasOwnProperty.call(overrides, property)) {
        return { value: overrides[property], enumerable: true, configurable: true, writable: false };
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
    ownKeys(target) {
      const keys = Reflect.ownKeys(target);
      for (const property of Object.keys(overrides)) {
        if (!keys.includes(property)) keys.push(property);
      }
      return keys;
    },
  }) as ShisoToolContext;
}

/** Bind non-secret provider provenance to one tool execution for the draft handoff. */
function withTurnProvider(
  ctx: ShisoToolContext,
  provider: { readonly providerId: string; readonly model: string } | undefined,
): ShisoToolContext {
  if (provider === undefined) return ctx;
  return new Proxy(ctx, {
    get(target, property, receiver) {
      if (property === 'turnProvider') return provider;
      return Reflect.get(target, property, receiver);
    },
    getOwnPropertyDescriptor(target, property) {
      if (property === 'turnProvider') {
        return { value: provider, enumerable: true, configurable: true, writable: false };
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  }) as ShisoToolContext;
}

/** Bind the application-only automated-import completeness policy to one tool context. */
function withRecipeImportPolicy(
  ctx: ShisoToolContext,
  requireComplete: boolean,
): ShisoToolContext {
  if (!requireComplete) return ctx;
  return new Proxy(ctx, {
    get(target, property, receiver) {
      if (property === 'requireCompleteRecipeImport') return true;
      return Reflect.get(target, property, receiver);
    },
    getOwnPropertyDescriptor(target, property) {
      if (property === 'requireCompleteRecipeImport') {
        return { value: true, enumerable: true, configurable: true, writable: false };
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  }) as ShisoToolContext;
}

/** How many verified findings survive across turns for continuation. */
const MAX_RETAINED_FINDINGS = 12;

/**
 * H-2S. Runs an UNAMBIGUOUS simple-edit command deterministically, with ZERO
 * provider calls, through the SAME application applier the model path uses.
 *
 * Returns null whenever the message is not a single unmistakable edit or the
 * application cannot complete it — the caller then runs the normal model turn.
 * It NEVER saves: a message that authorizes saving takes the normal flow, where
 * the trusted save-authorization boundary decides.
 */
async function tryDeterministicEdit(
  toolContext: ShisoToolContext,
  userMessage: string,
): Promise<{ readonly message: string; readonly summary: string } | null> {
  const recipe = toolContext.recipe;
  if (recipe === null || toolContext.applyIngredientEdits === undefined) return null;
  const restrictions = toolContext.turnRestrictions;
  if (
    restrictions !== undefined &&
    restrictions.restricted &&
    (restrictions.readOnly || restrictions.prohibitRecipeMutation)
  ) return null;
  // A message that asks to save goes through the full conversation + the save
  // authorization gate; this path never writes to the Vault.
  if (classifySaveIntent(userMessage).authorized) return null;
  const planned = planDeterministicIngredientEdit({
    userMessage,
    ingredients: recipe.ingredients,
  });
  if (planned.ok !== true) return null;

  let outcome;
  try {
    outcome = await toolContext.applyIngredientEdits([planned.plan.edit]);
  } catch {
    return null;
  }
  if (outcome.ok !== true || outcome.applied.length !== 1) return null;
  const applied = outcome.applied[0] as { before: string; after: string };
  return Object.freeze({
    message:
      `Changed **${applied.before}** → **${applied.after}** in the unsaved working copy. ` +
      `Nothing has been saved.`,
    summary: outcome.summary,
  });
}

/**
 * NUT-INTEL-01-F3 — exact affirmative correction intent.
 *
 * Only a direct correction sentence in the CURRENT user message can authorize
 * an authored-text mutation. Explanatory/quoting language, unrelated mentions,
 * and model arguments cannot create or widen this authorization.
 */
function exactCorrectionIntents(
  userMessage: string,
  context: { readonly recipe: { readonly ingredients: ReadonlyArray<{ readonly text: string; readonly line_ref?: string | null }> } | null },
): ReadonlyArray<import('../core/shiso/protocol').ShisoNutritionCorrectionIntent> {
  const normalize = (value: string): string => value
    .toLowerCase()
    .replace(/[\u2019']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const message = userMessage.trim();
  if (message.length === 0) return [];
  if (/^\s*(?:please\s+)?(?:explain|describe|what|why|how|tell|show|quote|example|for example)\b/i.test(message)) return [];
  if (/\b(?:leave|keep)\b.{0,70}\b(?:unchanged|as written|as is|intact|same)\b/i.test(message)) return [];
  // A later withdrawal or contradiction in the SAME current request must
  // prevent authorization even when an earlier sentence is a recognized
  // correction command. This remains a closed, conservative rejection list;
  // it is not a general natural-language authorization framework.
  if (/\b(?:do not|don't|dont|never|without)\s+(?:[a-z0-9]+\s+){0,4}(?:correct(?:ion|ing)?|change|changing|modify|modifying|edit|editing|rewrite|rewriting|apply|applying|update|updating|replace|replacing|make|making)\b/i.test(message)) return [];
  if (/\b(?:no\s+(?:correction|change|modification|edit)|not\s+(?:correct|change|modify|edit))\b/i.test(message)) return [];
  if (/\b(?:cancel|withdraw|revoke|scratch|forget|ignore|disregard)\b.{0,60}\b(?:that|this|it|the\s+(?:correction|change|edit|request)|correction|change|edit|request)\b/i.test(message)) return [];
  if (/\b(?:actually|instead|rather)\b.{0,80}\b(?:do not|don't|dont|never|leave|keep|cancel|withdraw|revoke|ignore|revert)\b/i.test(message)) return [];
  const recipe = context.recipe;
  if (recipe === null) return [];
  const intents: import('../core/shiso/protocol').ShisoNutritionCorrectionIntent[] = [];
  const pattern = /(?:^|[.!?]\s+)(?:please\s+)?(?:correct|change|replace|update)\s+([^.!?]+?)\s+(?:to|with|into)\s+([^.!?]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(message)) !== null) {
    const before = match[1]
      .replace(/^the\s+/i, '')
      .replace(/^(?:recipe\s+)?ingredient\s+(?:from\s+)?/i, '')
      .replace(/^the\s+/i, '')
      .replace(/^[\s'"]+|[\s'"]+$/g, '')
      .trim();
    const after = match[2]
      .replace(/\s+(?:and\s+)?(?:recalculate|then|also|please)\b.*$/i, '')
      .replace(/^[\s'"]+|[\s'"]+$/g, '')
      .trim();
    if (before.length === 0 || after.length === 0) continue;
    const targets = recipe.ingredients.filter((entry) => normalize(entry.text) === normalize(before));
    if (targets.length !== 1 || typeof targets[0].line_ref !== 'string') continue;
    intents.push(Object.freeze({
      line_ref: targets[0].line_ref,
      before_text: targets[0].text.trim(),
      after_text: after,
    }));
  }
  return intents;
}

/** Estimate requests go to the nutrition owner directly, never the recipe-edit model path. */
function requestsEstimatedNutrition(message: string): boolean {
  const text = message.toLowerCase().replace(/[’']/g, '');
  return (
    /\b(?:investigate|resolve|complete|finish|fix)\b.{0,80}\b(?:unresolved|remaining|missing)\b.{0,40}\b(?:nutrition|ingredients?|lines?)\b/.test(text) ||
    /\bfix\b.{0,50}\bmissing ingredients?\b/.test(text) ||
    /\b(fix|resolve|finish|complete)\b.{0,90}\b(?:last|remaining|unresolved|missing)\b.{0,35}\b(?:ingredients?|ings?)\b/.test(text) ||
    /\b(?:estimate|guess|calculate|find)\b.{0,60}\b(?:weight|amount)\b/.test(text) ||
    /\b(?:onions?|tomatoes?|ingredients?)\b.{0,70}\b(?:doesnt|dont|does not|do not|has no|have no|is missing|are missing|without)\b.{0,30}\b(?:weight|amount)\b/.test(text) ||
    /\b(?:finish|complete|fix|resolve|estimate|calculate)\b.{0,70}\bnutrition\b.{0,90}\b(?:for|on|of)\b.{0,50}\b(?:ingredients?|onions?|tomatoes?)\b/.test(text) ||
    /\b(resolve|estimate|calculate)\b.{0,90}\b(estimated nutrition|nutrition estimates?|using estimates?|with estimates?|not exact|doesnt have to be exact)\b/.test(text) ||
    /\b(use|using)\b.{0,40}\bestimated nutrition\b/.test(text) ||
    /\b(?:complete|finish|resolve)\b.{0,30}\b(?:my |the |this )?recipe'?s?\s+nutrition\b/.test(text) ||
    /\b(?:estimate|fill|cover)\b.{0,60}\b(?:whatever|anything|everything|what)\b.{0,40}\b(?:is |are |')?(?:missing|unresolved|left|remains)\b/.test(text) ||
    /\b(?:find|get|source|look up)\b.{0,70}\b(?:nutrition|nutrition information|nutrition values)\b.{0,80}\b(?:unresolved|missing|remaining|these)\b/.test(text) ||
    /\b(?:figure out|work out)\b.{0,50}\b(?:missing|unresolved|remaining)\b.{0,40}\b(?:ingredient\s+)?(?:amounts?|nutrition|weights?)\b/.test(text) ||
    /\b(?:finish|complete|resolve)\b.{0,30}\bnutrition\b/.test(text) ||
    /\b(?:use|using|go with)\b.{0,40}\b(?:an?\s+)?estimates?\b/.test(text)
  );
}

function requestsManualUsdaChoice(message: string): boolean {
  return /\b(?:use|choose|select|pick)\b.{0,45}\bthis\s+(?:usda\s+)?(?:food|match|record)\b/i.test(message)
    || /\b(?:use|choose|select|pick)\b.{0,60}\b(?:authenticated\s+)?(?:usda\s+)?(?:food|match|record|source)\b/i.test(message);
}

function normalizedFoodTokens(text: string): ReadonlySet<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => token.length > 3 && token.endsWith('s') ? token.slice(0, -1) : token),
  );
}

function userNamedBranch(userMessage: string, branch: string): boolean {
  const messageTokens = normalizedFoodTokens(userMessage);
  return [...normalizedFoodTokens(branch)].every((token) => messageTokens.has(token));
}

/**
 * Executes the one safe autonomous-selection step that the owner asked for in
 * plain language ("pick the honey"). This is intentionally generic: it only
 * operates on a currently unresolved authored alternative, derives the food
 * and portion from the authenticated session, and re-enters the normal
 * `select_usda_nutrition_source` tool. It never invents an FDC id or a weight.
 */
async function tryDeterministicNutritionSourceSelection(
  toolContext: ShisoToolContext,
  userMessage: string,
  signal?: AbortSignal,
): Promise<ShisoObservation | null> {
  if (signal?.aborted || toolContext.session === null || toolContext.nutrition === null || toolContext.recipe === null) return null;
  if (toolContext.applyNutritionSourceSelection === undefined) return null;
  if (!/\b(?:pick|choose|select|use|go\s+with)\b/i.test(userMessage)) return null;

  for (const line of toolContext.recipe.ingredients) {
    if (typeof line.line_ref !== 'string') continue;
    const projection = projectIngredientAlternatives(line.text);
    if (projection === null) continue;
    const branch = projection.alternatives.find((candidate) => userNamedBranch(userMessage, candidate));
    if (branch === undefined) continue;
    const parsed = parseIngredient({
      original: line.text,
      name: branch,
      ...(line.amount !== undefined ? { amount: line.amount } : {}),
      ...(line.unit !== undefined ? { unit: line.unit } : {}),
    });
    if (!parsed.ok || parsed.parsed.measurement_kind !== 'volume' || parsed.parsed.milliliters === undefined) continue;

    const search = toolContext.session.searchFoods(branch, 12);
    if (!search.ok) continue;
    const branchTokens = normalizedFoodTokens(branch);
    for (const candidate of search.results) {
      const candidateTokens = normalizedFoodTokens(candidate.description);
      if (![...branchTokens].every((token) => candidateTokens.has(token))) continue;
      const portionIndex = selectDeterministicVolumePortionIndex(
        toolContext.session,
        candidate.fdc_id,
        parsed.parsed.milliliters,
        parsed.parsed.raw_unit,
        branch,
      );
      if (portionIndex === undefined) continue;
      const trustedContext: ShisoToolContext = {
        ...toolContext,
        ...(toolContext.turnRestrictions !== undefined ? { turnRestrictions: toolContext.turnRestrictions } : {}),
        isTrustedNutritionSourceSelection: (lineRef, description) =>
          (toolContext.isTrustedNutritionSourceSelection?.(lineRef, description) === true) ||
          (lineRef === line.line_ref && userNamedBranch(userMessage, description)),
      };
      return executeShisoTool(
        {
          tool: 'select_usda_nutrition_source',
          line_ref: line.line_ref,
          fdc_id: candidate.fdc_id,
          portion_index: portionIndex,
        },
        trustedContext,
        signal,
      );
    }
  }
  return null;
}

function requestsAffirmativeNutritionApply(message: string): boolean {
  const text = message.toLowerCase().replace(/[’']/g, '');
  if (/\b(?:do not|don't|dont|without)\s+(?:apply|save)\b/.test(text)) return false;
  if (/^(?:yes[,\s]*|please\s+)?apply(?:[.!]?)$/.test(text.trim())) return true;
  return /\bapply\b/.test(text) && /\b(?:nutrition|review|changes?|it)\b/.test(text);
}

function lastAssistantText(state: ShisoConversationState): string {
  return [...state.messages].reverse().find((message) => message.role === 'assistant')?.text ?? '';
}

function conversationAwaitsCookingRetention(lastAssistant: string): boolean {
  return /cooking retention|how much.{0,100}\b(?:oil|fat|marinade)\b|actually ends up|retained in the (?:food|fish|dish)|remaining on the food|discarded marinade|retention unresolved/i.test(lastAssistant);
}

function requestsCookingRetentionEstimate(message: string): boolean {
  const text = message.toLowerCase().replace(/[’']/g, '');
  if (/\b(?:do not|don't|dont|without)\b.{0,30}\b(?:estimate|guess)\b/.test(text)) return false;
  return (
    /\b(?:use|using|go with)\b.{0,50}\b(?:your |my |an? |the )?best\s+estimate\b/.test(text) ||
    /\b(?:use|using|go with)\b.{0,40}\bestimate\b/.test(text) ||
    /\bestimate\b.{0,70}\b(?:how much|amount|quantity|fraction|percent|percentage)\b.{0,60}\b(?:oil|fat|marinade|ends up|retained|absorbed|eaten|consumed)\b/.test(text) ||
    /\bestimate\b.{0,70}\b(?:oil|fat|marinade)\b.{0,50}\b(?:ends up|retained|absorbed|eaten|consumed)\b/.test(text) ||
    /\bhow much\b.{0,40}\b(?:oil|fat)\b.{0,40}\b(?:actually )?ends up\b/.test(text)
  );
}

// Linear, deterministic quantity scanner. Never use backtracking alternations
// over repeated digit/separator groups: adversarial inputs such as long runs of
// "0", "0/", "." or "0 0/" must terminate in one bounded pass.
const QUANTITY_RESTATEMENT_UNITS: ReadonlyArray<string> = Object.freeze([
  'tablespoons', 'tablespoon', 'teaspoons', 'teaspoon',
  'kilograms', 'kilogram', 'milliliters', 'milliliter',
  'pounds', 'pound', 'ounces', 'ounce', 'liters', 'liter',
  'cups', 'cup', 'tbsp', 'tsp', 'lbs', 'lb', 'kg', 'ml', 'oz',
  'grams', 'gram', 'g', 'l',
]);
const QUANTITY_UNICODE_FRACTIONS: ReadonlySet<string> = new Set([
  '¼', '½', '¾', '⅐', '⅑', '⅒', '⅓', '⅔', '⅕', '⅖', '⅗', '⅘', '⅙', '⅚', '⅛', '⅜', '⅝', '⅞',
]);

function isAsciiDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

function isQuantityWhitespace(char: string): boolean {
  return char.length > 0 && char.trim().length === 0;
}

function isWordBoundaryCharacter(char: string): boolean {
  const code = char.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function scanDigits(text: string, start: number): number {
  let index = start;
  while (index < text.length && isAsciiDigit(text[index]!)) index += 1;
  return index;
}

function skipQuantityWhitespace(text: string, start: number): number {
  let index = start;
  while (index < text.length && isQuantityWhitespace(text[index]!)) index += 1;
  return index;
}

function hasSupportedQuantityUnitAt(text: string, start: number): boolean {
  for (const unit of QUANTITY_RESTATEMENT_UNITS) {
    const end = start + unit.length;
    if (end > text.length) continue;
    if (text.slice(start, end).toLowerCase() !== unit) continue;
    if (end === text.length || !isWordBoundaryCharacter(text[end]!)) return true;
  }
  return false;
}

function quantityPrefixEnd(text: string): number {
  if (text.length === 0) return -1;
  const first = text[0]!;
  if (isAsciiDigit(first)) {
    const integerEnd = scanDigits(text, 0);
    // Mixed numeric fraction: "1 1/2" (whitespace around the slash allowed).
    let mixedStart = skipQuantityWhitespace(text, integerEnd);
    if (mixedStart > integerEnd && mixedStart < text.length && isAsciiDigit(text[mixedStart]!)) {
      const numeratorEnd = scanDigits(text, mixedStart);
      const slashStart = skipQuantityWhitespace(text, numeratorEnd);
      if (slashStart < text.length && text[slashStart] === '/') {
        const denominatorStart = skipQuantityWhitespace(text, slashStart + 1);
        if (denominatorStart < text.length && isAsciiDigit(text[denominatorStart]!)) {
          return scanDigits(text, denominatorStart);
        }
      }
    }
    // Simple fraction: "1/2" or "1 / 2".
    const slashStart = skipQuantityWhitespace(text, integerEnd);
    if (slashStart < text.length && text[slashStart] === '/') {
      const denominatorStart = skipQuantityWhitespace(text, slashStart + 1);
      if (denominatorStart < text.length && isAsciiDigit(text[denominatorStart]!)) {
        return scanDigits(text, denominatorStart);
      }
    }
    // Decimal: "1.5" (leading digits required after the decimal point).
    if (integerEnd + 1 < text.length && text[integerEnd] === '.' && isAsciiDigit(text[integerEnd + 1]!)) {
      return scanDigits(text, integerEnd + 1);
    }
    // Mixed unicode fraction: "1½" or "1 ½".
    const unicodeStart = skipQuantityWhitespace(text, integerEnd);
    if (unicodeStart < text.length && QUANTITY_UNICODE_FRACTIONS.has(text[unicodeStart]!)) {
      return unicodeStart + 1;
    }
    return integerEnd;
  }
  if (first === '.') {
    if (text.length > 1 && isAsciiDigit(text[1]!)) return scanDigits(text, 1);
    return -1;
  }
  if (QUANTITY_UNICODE_FRACTIONS.has(first)) return 1;
  return -1;
}

export function parseQuantityRestatement(message: string): string | null {
  const trimmed = message.trim().replace(/^["']|["']$/g, '');
  const normalized = trimmed.replace(/^(?:use|it(?:'s| is)|we use|i used|about|exactly|just)\s+/i, '').trim();
  const quantityEnd = quantityPrefixEnd(normalized);
  if (quantityEnd <= 0) return null;
  const unitStart = skipQuantityWhitespace(normalized, quantityEnd);
  if (!hasSupportedQuantityUnitAt(normalized, unitStart)) return null;
  // A restated quantity is a quantity answer only, never a retained amount.
  if (/\b(?:retained|absorbed|ends up|remains?|eaten|consumed|discard)/i.test(normalized)) return null;
  return normalized.slice(0, 120);
}

interface CookingRetentionTarget {
  readonly line_ref: string;
  readonly original_text: string;
  readonly source_description?: string;
  readonly resolved_grams: number;
  readonly authored_label: string;
}

function resolvedCookingTargets(ctx: ShisoToolContext): ReadonlyArray<CookingRetentionTarget> {
  if (ctx.recipe === null || ctx.recipe === undefined || ctx.nutrition === null || ctx.nutrition === undefined) {
    return Object.freeze([]);
  }
  if (!Array.isArray(ctx.nutrition.rows)) return Object.freeze([]);
  const targets: CookingRetentionTarget[] = [];
  for (const row of ctx.nutrition.rows) {
    if (
      row.status === 'needs_amount' ||
      row.status === 'needs_match' ||
      row.status === 'review_suggested' ||
      typeof row.resolved_grams !== 'number' ||
      !Number.isFinite(row.resolved_grams) ||
      row.resolved_grams <= 0 ||
      row.cooking_adjustment !== undefined ||
      row.cooking_adjustment_issue !== undefined
    ) {
      continue;
    }
    const ingredient = ctx.recipe.ingredients.find((entry) => entry.line_ref === row.line_ref);
    if (ingredient === undefined) continue;
    targets.push({
      line_ref: row.line_ref,
      original_text: row.original_text,
      ...(row.selected_description !== undefined ? { source_description: row.selected_description } : {}),
      resolved_grams: row.resolved_grams,
      authored_label: ingredient.text || row.original_text,
    });
  }
  return Object.freeze(targets);
}

/**
 * ASA-06-L2: the exact eligible resolved feeding set for a cooking-aware
 * request. The candidate predicate helps decide whether cooking analysis is
 * relevant, but once analysis runs the culinary model evaluates every eligible
 * resolved ingredient, not a regex-selected subset.
 */
function eligibleResolvedCookingTargets(ctx: ShisoToolContext): ReadonlyArray<CookingRetentionTarget> {
  const resolved = resolvedCookingTargets(ctx);
  if (resolved.length === 0 || ctx.recipe === null || ctx.recipe === undefined) return Object.freeze([]);
  const selected = selectEligibleCookingDecisionTargets({
    recipe: { instructions: ctx.recipe.instructions },
    targets: resolved.map((target) => ({
      line_ref: target.line_ref,
      original_text: target.original_text,
      ...(target.source_description !== undefined ? { source_description: target.source_description } : {}),
      resolved_grams: target.resolved_grams,
    })),
  });
  const byRef = new Map(resolved.map((target) => [target.line_ref, target] as const));
  return Object.freeze(selected.flatMap((target) => {
    const original = byRef.get(target.line_ref);
    return original === undefined ? [] : [original];
  }));
}

function cookingRelevantTargets(
  ctx: ShisoToolContext,
  targets: ReadonlyArray<CookingRetentionTarget>,
): ReadonlyArray<CookingRetentionTarget> {
  if (ctx.recipe === null || ctx.recipe === undefined) return Object.freeze([]);
  const candidates = selectCookingRetentionCandidateTargets({
    recipe: { instructions: ctx.recipe.instructions },
    targets: targets.map((target) => ({
      line_ref: target.line_ref,
      original_text: target.original_text,
      ...(target.source_description !== undefined ? { source_description: target.source_description } : {}),
      resolved_grams: target.resolved_grams,
    })),
  });
  const refs = new Set(candidates.map((candidate) => candidate.line_ref));
  return Object.freeze(targets.filter((target) => refs.has(target.line_ref)));
}

function dedupeNutritionStatusSentences(text: string): string {
  let output = text.replace(/\s+/g, ' ').trim();
  let previous = '';
  while (previous !== output) {
    previous = output;
    output = output.replace(
      /(Nothing was applied or saved\.)(?:\s*Nothing was applied or saved\.)+/gi,
      '$1',
    );
  }
  return output;
}

function cookingClarificationMessage(
  targets: ReadonlyArray<CookingRetentionTarget>,
): string {
  const target = targets[0];
  if (target === undefined) {
    return 'How much of any cooking oil, fat, or marinade actually ends up eaten — or may I use a disclosed estimate? Nothing was applied or saved.';
  }
  const parsed = parseIngredient(target.original_text);
  const quantity = parsed.ok && parsed.parsed.amount !== null && parsed.parsed.raw_unit
    ? `${parsed.parsed.amount} ${parsed.parsed.raw_unit}`
    : target.original_text.slice(0, 80);
  const label = target.original_text.slice(0, 120);
  return `“${label}” is authored as ${quantity} (${Math.round(target.resolved_grams * 10) / 10} g resolved). That is the quantity used, not the amount retained. How much actually ends up eaten — or may I use a disclosed cooking-retention estimate? Nothing was applied or saved.`;
}

interface CookingRetentionProgress {
  readonly ok: boolean;
  readonly toolsUsed: readonly string[];
  readonly observations: readonly ShisoObservation[];
  readonly message: string;
  readonly applied: boolean;
  readonly responded: boolean;
}

type ValidatedCookingProposal = import('../core/shiso/protocol').ShisoCookingRetentionProposal;

function validateCookingProposalsForTargets(
  raw: unknown,
  allowedRefs: ReadonlyArray<string>,
): { readonly ok: true; readonly proposals: ReadonlyArray<ValidatedCookingProposal> }
  | { readonly ok: false; readonly code: 'invalid_target' | 'invalid_response'; readonly message: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
  }
  const allowed = new Set(allowedRefs);
  if (raw.length > allowedRefs.length) {
    return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
  }
  const allowedKeys = new Set(['line_ref', 'decision', 'retention_percent', 'rationale', 'limitations']);
  const seen = new Set<string>();
  const proposals: ValidatedCookingProposal[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
    }
    const row = entry as Record<string, unknown>;
    if (Object.keys(row).some((key) => !allowedKeys.has(key))) {
      return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
    }
    const lineRef = typeof row['line_ref'] === 'string' ? row['line_ref'].trim() : '';
    if (lineRef.length === 0 || lineRef.length > MAX_AI_COOKING_LINE_REF_LENGTH) {
      return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
    }
    if (!allowed.has(lineRef)) {
      return {
        ok: false,
        code: 'invalid_target',
        message: 'SHISO returned a cooking decision for an ingredient that was not authorized for this analysis. The batch was discarded and the working review is unchanged.',
      };
    }
    if (seen.has(lineRef)) {
      return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
    }
    seen.add(lineRef);
    const decision = row['decision'];
    if (
      decision !== 'no_adjustment' &&
      decision !== 'retained_percent' &&
      decision !== 'discarded' &&
      decision !== 'unresolved'
    ) {
      return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
    }
    const rawRationale = row['rationale'];
    const rationale = typeof rawRationale === 'string' ? rawRationale.trim() : '';
    if (
      typeof rawRationale !== 'string' ||
      rationale.length > MAX_AI_COOKING_RATIONALE_LENGTH ||
      /[\u0000-\u001f\u007f-\u009f]/.test(rationale) ||
      (decision !== 'no_adjustment' && rationale.length === 0)
    ) {
      return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
    }
    let limitations: string | undefined;
    const rawLimitations = row['limitations'];
    if (rawLimitations !== undefined && rawLimitations !== null) {
      if (typeof rawLimitations !== 'string') {
        return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
      }
      const trimmed = rawLimitations.trim();
      if (trimmed.length > MAX_AI_COOKING_LIMITATIONS_LENGTH || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) {
        return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
      }
      if (trimmed.length > 0) limitations = trimmed;
    }
    const rawPercent = row['retention_percent'];
    let retentionPercent: number | null = null;
    if (decision === 'retained_percent') {
      if (
        typeof rawPercent !== 'number' ||
        !Number.isFinite(rawPercent) ||
        rawPercent <= 0 ||
        rawPercent > 100 ||
        Object.is(rawPercent, -0)
      ) {
        return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
      }
      retentionPercent = rawPercent;
    } else if (decision === 'discarded') {
      if (rawPercent !== null && rawPercent !== undefined && rawPercent !== 0) {
        return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
      }
      retentionPercent = 0;
    } else if (rawPercent !== null && rawPercent !== undefined) {
      return { ok: false, code: 'invalid_response', message: 'SHISO returned an unusable cooking analysis. The batch was discarded and the working review is unchanged.' };
    }
    proposals.push(Object.freeze({
      line_ref: lineRef,
      decision,
      retention_percent: retentionPercent,
      rationale,
      ...(limitations !== undefined ? { limitations } : {}),
    }));
  }
  return { ok: true, proposals: Object.freeze(proposals) };
}

function cookingTargetLabel(
  targets: ReadonlyArray<CookingRetentionTarget>,
  lineRef: string,
  label?: string,
): string {
  const target = targets.find((entry) => entry.line_ref === lineRef);
  const readable = label?.trim() || target?.authored_label?.trim() || target?.original_text?.trim();
  return readable && readable.length > 0 ? readable : 'ingredient';
}

function buildReadOnlyAdvisoryMessage(
  resultMessage: string,
  proposals: ReadonlyArray<ValidatedCookingProposal>,
  targets: ReadonlyArray<CookingRetentionTarget>,
): string {
  const round = (value: number): number => Math.round(value * 10) / 10;
  const actionable = proposals.filter((proposal) => proposal.decision !== 'no_adjustment');
  if (actionable.length === 0) {
    return `${resultMessage} Read-only advisory: no cooking-retention adjustment was suggested; the authored quantities remain unchanged. The active nutrition review, recipe, and Vault were not changed; nothing was applied or saved.`.replace(/\s+/g, ' ').trim();
  }
  const lines = actionable.map((proposal) => {
    const target = targets.find((entry) => entry.line_ref === proposal.line_ref);
    const label = cookingTargetLabel(targets, proposal.line_ref);
    const source = target !== undefined && Number.isFinite(target.resolved_grams)
      ? round(target.resolved_grams)
      : null;
    const rationale = proposal.rationale.trim().length > 0
      ? ` Rationale: ${proposal.rationale.trim()}`
      : '';
    const limitations = proposal.limitations !== undefined && proposal.limitations.trim().length > 0
      ? ` Limitation: ${proposal.limitations.trim()}`
      : '';
    if (proposal.decision === 'retained_percent') {
      const percent = proposal.retention_percent;
      const consumed = typeof percent === 'number' && source !== null
        ? cookingAdvisoryConsumedGrams(source, percent)
        : undefined;
      if (typeof percent === 'number' && consumed !== undefined && source !== null) {
        return `${label}: ${round(consumed)} g of ${source} g retained (${Math.round(percent * 100) / 100}%) (disclosed SHISO culinary estimate, not USDA evidence).${rationale}${limitations}`;
      }
      return `${label}: advisory retained percentage ${typeof percent === 'number' ? `${percent}%` : 'unavailable'} could not be safely calculated against the current source mass; no value was applied.${rationale}${limitations}`;
    }
    if (proposal.decision === 'discarded') {
      return `${label}: discarded/not consumed (0 g${source !== null ? ` of ${source} g` : ''} contributes).${rationale}${limitations}`;
    }
    return `${label}: cooking retention unresolved; the line would be withheld from definitive totals and coverage remains partial.${rationale}${limitations}`;
  });
  return `${resultMessage} Read-only advisory (no active review, recipe, or Vault changes): ${lines.join(' ')} The active nutrition review remains unchanged; nothing was applied or saved.`.replace(/\s+/g, ' ').trim();
}

async function applyCookingRetentionEstimate(
  ctx: ShisoToolContext,
  targets: ReadonlyArray<CookingRetentionTarget>,
  restrictions: ShisoTurnRestrictions,
  signal?: AbortSignal,
): Promise<CookingRetentionProgress> {
  const respondedFailure = (message: string, toolsUsed: readonly string[] = [], observations: readonly ShisoObservation[] = []): CookingRetentionProgress => ({
    ok: false,
    toolsUsed: Object.freeze([...toolsUsed]),
    observations: Object.freeze([...observations]),
    message,
    applied: false,
    responded: true,
  });
  if (ctx.recipe === null || ctx.recipe === undefined || targets.length === 0) {
    return respondedFailure('No resolved cooking-retention line is available to estimate.');
  }
  if (!restrictions.prohibitWorkingReviewMutation && ctx.applyNutritionCookingBatch === undefined) {
    return respondedFailure('The application-owned nutrition review does not accept a coherent cooking-adjustment batch right now.');
  }
  if (ctx.proposeNutritionCookingRetention === undefined) {
    return respondedFailure('The active nutrition owner cannot request culinary-model cooking-retention analysis right now; nothing was applied or saved.');
  }
  const targetRefs = targets.map((target) => target.line_ref);
  const requestBinding = captureCookingEvidenceFromToolContext(ctx, targetRefs);
  if (requestBinding === null) {
    return respondedFailure('The nutrition evidence could not be bound before cooking-retention analysis; nothing was requested, applied, or saved.');
  }
  let result;
  try {
    result = await ctx.proposeNutritionCookingRetention({
      ...(signal !== undefined ? { signal } : {}),
      targetLineRefs: targetRefs,
    });
  } catch {
    return respondedFailure('SHISO culinary analysis could not be completed; nothing was applied or saved.');
  }
  if (signal?.aborted) return respondedFailure('Cooking-retention analysis was cancelled.');
  if (result.ok !== true) {
    return respondedFailure(result.message || 'SHISO culinary analysis failed; nothing was applied or saved.');
  }
  const acceptanceBinding = captureCookingEvidenceFromToolContext(ctx, targetRefs);
  if (!sameCookingEvidenceBinding(requestBinding, acceptanceBinding)) {
    return respondedFailure('The recipe, review, source, or Vault evidence changed while the culinary estimate was running; the obsolete estimate was discarded and nothing was applied or saved.');
  }
  const validated = validateCookingProposalsForTargets(result.proposals ?? [], targetRefs);
  if ('message' in validated) {
    return respondedFailure(validated.message);
  }
  const proposals = validated.proposals;
  if (restrictions.prohibitWorkingReviewMutation) {
    return {
      ok: true,
      toolsUsed: Object.freeze([]),
      observations: Object.freeze([]),
      message: buildReadOnlyAdvisoryMessage(result.message, proposals, targets),
      applied: false,
      responded: true,
    };
  }
  const toolsUsed: string[] = [];
  const observations: ShisoObservation[] = [];
  const actionable = proposals.filter((proposal) => proposal.decision !== 'no_adjustment');
  let batchOutcome: import('../core/shiso/protocol').ShisoCookingBatchOutcome | null = null;
  if (actionable.length > 0) {
    batchOutcome = await ctx.applyNutritionCookingBatch!({
      proposals: actionable.map((proposal) => ({
        line_ref: proposal.line_ref,
        decision: proposal.decision === 'retained_percent' ? 'retained_percent'
          : proposal.decision === 'discarded' ? 'discarded' : 'unresolved',
        retention_percent: proposal.retention_percent,
        rationale: proposal.rationale,
        ...(proposal.limitations !== undefined ? { limitations: proposal.limitations } : {}),
      })),
      expectedTargetRefs: targetRefs,
      expectedEvidenceBinding: requestBinding,
    });
    toolsUsed.push('set_cooking_adjustment');
    if (!batchOutcome.ok) {
      return respondedFailure(
        batchOutcome.summary || 'The cooking-retention proposal could not be applied; the working review is unchanged.',
        toolsUsed,
        observations,
      );
    }
    observations.push({
      ok: true,
      tool: 'set_cooking_adjustment',
      summary: batchOutcome.summary,
      data: { applied_count: batchOutcome.applied.length },
    });
  }
  const review = await executeShisoTool({ tool: 'get_nutrition_review', include_ingredients: false }, ctx, signal);
  toolsUsed.push('get_nutrition_review');
  observations.push(review);
  const reviewData = review.ok ? review.data : {};
  const workingReviewData = reviewData['working_review'];
  const activeData = reviewData['active_nutrition'];
  const nestedTotals = (value: unknown): Record<string, unknown> | null => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const totals = (value as Record<string, unknown>)['totals'];
    if (totals === null || typeof totals !== 'object' || Array.isArray(totals)) return null;
    const entire = (totals as Record<string, unknown>)['entire_recipe'];
    return entire !== null && typeof entire === 'object' && !Array.isArray(entire)
      ? entire as Record<string, unknown>
      : null;
  };
  const totalsObject =
    (reviewData['display_totals'] !== null && typeof reviewData['display_totals'] === 'object'
      ? reviewData['display_totals'] as Record<string, unknown>
      : null) ??
    nestedTotals(workingReviewData) ??
    nestedTotals(activeData) ??
    (reviewData['canonical_totals'] !== null && typeof reviewData['canonical_totals'] === 'object'
      ? reviewData['canonical_totals'] as Record<string, unknown>
      : null);
  const totalsLine = totalsObject !== null ? formatCookingTotals(totalsObject) : '';
  const applied = batchOutcome?.applied ?? [];
  if (applied.length === 0) {
    const message = `${result.message} No cooking-retention adjustment was needed; the authored quantities remain unchanged. ${totalsLine} The working review remains unchanged; nothing was applied to the recipe or saved.`.replace(/\s+/g, ' ').trim();
    return {
      ok: true,
      toolsUsed: Object.freeze(toolsUsed),
      observations: Object.freeze(observations),
      message,
      applied: false,
      responded: true,
    };
  }
  const lines = applied.map((entry) => {
    const label = cookingTargetLabel(targets, entry.line_ref, entry.label);
    const rationale = entry.rationale.trim().length > 0
      ? ` Rationale: ${entry.rationale.trim()}`
      : '';
    const limitations = entry.limitations !== undefined && entry.limitations.trim().length > 0
      ? ` Limitation: ${entry.limitations.trim()}`
      : '';
    if (entry.decision === 'retained_percent') {
      const consumed = Math.round((entry.consumed_grams ?? 0) * 10) / 10;
      const source = Math.round(entry.source_grams * 10) / 10;
      const percent = entry.retention_percent;
      return `${label}: ${consumed} g of ${source} g retained${percent !== null ? ` (${percent}%)` : ''} (disclosed SHISO culinary estimate, not USDA evidence).${rationale}${limitations}`;
    }
    if (entry.decision === 'discarded') return `${label}: discarded/not consumed (0 g contributes).${rationale}${limitations}`;
    return `${label}: cooking retention unresolved; the line is withheld from definitive totals and coverage is partial.${rationale}${limitations}`;
  });
  return {
    ok: true,
    toolsUsed: Object.freeze(toolsUsed),
    observations: Object.freeze(observations),
    message: `${result.message} ${lines.join(' ')} ${totalsLine} The working review was recalculated; nothing was applied to the recipe or saved yet.`.replace(/\s+/g, ' ').trim(),
    applied: true,
    responded: true,
  };
}

function formatCookingTotals(totals: Record<string, unknown>): string {
  const parts: string[] = [];
  const calories = totals['calories'];
  if (typeof calories === 'number' && Number.isFinite(calories)) parts.push(`${Math.round(calories)} kcal`);
  for (const [key, label] of [['fat', 'fat'], ['protein', 'protein'], ['carbohydrates', 'carbohydrates']] as const) {
    const value = totals[key];
    if (typeof value === 'number' && Number.isFinite(value)) parts.push(`${Math.round(value * 10) / 10} g ${label}`);
  }
  return parts.length > 0 ? `Current entire-recipe working totals: ${parts.join(', ')}.` : '';
}

function conversationAwaitsNutritionChoices(state: ShisoConversationState): boolean {
  const lastAssistant = [...state.messages].reverse().find((message) => message.role === 'assistant')?.text ?? '';
  return /consolidated choice|which did you actually use|what measured amount|the authored amount is already stated|validated estimate|what gram weight|still unresolved/i.test(lastAssistant);
}

/**
 * Formats only the choices that are still genuinely open AFTER completion.
 * Pre-completion measurement prompts must never survive a validated AI estimate
 * for the same line.
 */
function nutritionPendingQuestion(
  pending: readonly Record<string, unknown>[],
): string | null {
  if (pending.length === 0) return null;
  const parts = pending.slice(0, 6).map((choice, index) => {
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
  return `I can finish the nutrition after one consolidated choice set: ${parts.join(' ')}`;
}

function requestsVaultCount(message: string): boolean {
  const text = message.toLowerCase().replace(/[’']/g, '');
  // Exact count questions only. A broader "how many ... recipes" phrase must not
  // hijack a filtered question such as "how many Italian recipes ...".
  return /^\s*how many recipes\s+(?:are\s+)?(?:in|do i have in)\s+(?:my|the|this)\s+vault\s*[?.!]?\s*$/i.test(text) ||
    /^\s*(?:what is|what's)\s+(?:the\s+)?(?:recipe|recipes)\s+count\s+(?:in|for)\s+(?:my|the|this)\s+vault\s*[?.!]?\s*$/i.test(text);
}


interface NutritionInitResult {
  readonly ok: boolean;
  readonly tools: readonly string[];
  readonly message: string | null;
}

/**
 * The application already owns a review initializer. A SHISO investigation may
 * use it when the user explicitly asked SHISO to investigate/resolve nutrition;
 * this is the same loader and analyzer the visible Generate Nutrition action
 * uses, and it changes only the UNSAVED working review.
 */
async function ensureNutritionReviewForInvestigation(
  toolContext: ShisoToolContext,
  signal?: AbortSignal,
): Promise<NutritionInitResult> {
  if (toolContext.nutrition !== null && toolContext.preferIndependentNutritionOwner !== true) {
    return { ok: true, tools: [], message: null };
  }
  const tools: string[] = [];
  if (toolContext.session === null) {
    if (toolContext.loadBundle === undefined) {
      return { ok: false, tools, message: 'The authenticated USDA catalogue is not available in this deployment.' };
    }
    try {
      await toolContext.loadBundle();
    } catch {
      return { ok: false, tools, message: 'The authenticated USDA catalogue could not be loaded.' };
    }
    tools.push('load_usda_catalog');
  }
  if (signal?.aborted) return { ok: false, tools, message: 'The nutrition investigation was cancelled.' };
  if (toolContext.session === null) {
    return { ok: false, tools, message: 'The authenticated USDA catalogue is not available.' };
  }
  if (toolContext.runAnalysis === undefined) {
    if (toolContext.nutrition !== null) return { ok: true, tools: [], message: null };
    return { ok: false, tools, message: 'The application-owned nutrition analysis is not available for this recipe.' };
  }
  let outcome;
  try {
    outcome = await toolContext.runAnalysis(signal);
  } catch {
    return { ok: false, tools, message: 'The application-owned nutrition analysis could not be initialized.' };
  }
  tools.push('run_nutrition_analysis');
  if (signal?.aborted) return { ok: false, tools, message: 'The nutrition investigation was cancelled.' };
  if (!outcome.ok) {
    if (toolContext.nutrition !== null) return { ok: true, tools, message: null };
    return { ok: false, tools, message: outcome.message ?? 'The application-owned nutrition analysis could not be initialized.' };
  }
  // The owner may publish the review from a React effect. Wait one event-loop
  // turn, exactly as the existing post-selection handoff does.
  if (toolContext.nutrition === null) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  if (toolContext.nutrition === null) {
    return { ok: false, tools, message: 'The nutrition analysis ran, but its review was not published to SHISO.' };
  }
  return { ok: true, tools, message: null };
}

interface CulinaryProgress {
  readonly tools: readonly string[];
  readonly pending: readonly Record<string, unknown>[];
  readonly question: string | null;
  readonly selected: number;
  readonly selectedSources: readonly string[];
  readonly selectedLineRefs: readonly string[];
  readonly investigation: ShisoObservation | null;
  readonly error: string | null;
}

/**
 * Deterministic identity-first progress for an explicitly broad "resolve the
 * remaining nutrition" request. It asks the existing batch investigation what
 * is genuinely selectable, promotes only candidates the application already
 * authenticated, and leaves authored choices/mixtures/measurements to the user.
 * It never invents a food, portion, gram, or nutrient.
 */
async function tryCulinaryIdentityProgress(
  toolContext: ShisoToolContext,
  signal?: AbortSignal,
): Promise<CulinaryProgress> {
  if (signal?.aborted) {
    return { tools: [], pending: [], question: null, selected: 0, selectedSources: [], selectedLineRefs: [], investigation: null, error: 'The nutrition investigation was cancelled.' };
  }
  const initialized = await ensureNutritionReviewForInvestigation(toolContext, signal);
  if (!initialized.ok) {
    return { tools: initialized.tools, pending: [], question: null, selected: 0, selectedSources: [], selectedLineRefs: [], investigation: null, error: initialized.message };
  }
  let investigation: ShisoObservation;
  try {
    investigation = await executeShisoTool({ tool: 'investigate_unresolved_ingredients' }, toolContext, signal);
  } catch {
    return { tools: initialized.tools, pending: [], question: null, selected: 0, selectedSources: [], selectedLineRefs: [], investigation: null, error: 'The nutrition review could not be investigated.' };
  }
  if (signal?.aborted) {
    return { tools: initialized.tools, pending: [], question: null, selected: 0, selectedSources: [], selectedLineRefs: [], investigation: null, error: 'The nutrition investigation was cancelled.' };
  }
  if (!investigation.ok) {
    return { tools: [...initialized.tools, investigation.tool], pending: [], question: null, selected: 0, selectedSources: [], selectedLineRefs: [], investigation: null, error: (investigation as { message: string }).message };
  }
  const data = investigation.data;
  const tools: string[] = [...initialized.tools, 'investigate_unresolved_ingredients'];
  const actions = Array.isArray(data['next_actions'])
    ? data['next_actions'].filter((entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry))
    : [];
  let selected = 0;
  const selectedSources: string[] = [];
  const selectedLineRefs: string[] = [];
  const basisFailures: Array<{ readonly lineRef: string; readonly message: string }> = [];
  for (const action of actions.slice(0, 8)) {
    if (action['kind'] !== 'select_source') continue;
    const lineRef = action['line_ref'];
    const fdcId = action['fdc_id'];
    const portionIndex = action['portion_index'];
    const directMass = typeof action['direct_mass_grams'] === 'number';
    if (typeof lineRef !== 'string' || typeof fdcId !== 'number') continue;
    if (typeof portionIndex !== 'number' && !directMass) continue;
    let selection: ShisoObservation;
    try {
      selection = await executeShisoTool({
        tool: 'select_usda_nutrition_source',
        line_ref: lineRef,
        fdc_id: fdcId,
        ...(typeof portionIndex === 'number' ? { portion_index: portionIndex } : {}),
      }, toolContext, signal);
    } catch {
      continue;
    }
    tools.push('select_usda_nutrition_source');
    if (selection.ok) {
      selected += 1;
      const description = typeof selection.data['description'] === 'string' ? selection.data['description'] : null;
      const grams = typeof selection.data['resolved_grams'] === 'number' ? selection.data['resolved_grams'] : null;
      const roundedGrams = grams === null ? null : Math.round(grams * 100) / 100;
      if (description !== null) selectedSources.push(`${description}${roundedGrams !== null ? ` (${roundedGrams} g)` : ''}`);
      selectedLineRefs.push(lineRef);
    } else {
      const failure = selection as Extract<ShisoObservation, { ok: false }>;
      if (failure.code === 'edible_basis_required') {
        // A deterministic selection cannot repair a purchased-versus-edible
        // basis mismatch by itself. Keep the actionable problem for the final
        // report and block automatic Apply/Save until the owner/SHISO supplies a
        // justified yield or a compatible source.
        basisFailures.push({ lineRef, message: failure.message });
      }
    }
  }
  const pending = [
    ...(Array.isArray(data['pending_user_choices'])
      ? data['pending_user_choices'].filter((entry): entry is Record<string, unknown> =>
          entry !== null && typeof entry === 'object' && !Array.isArray(entry))
      : []),
    ...basisFailures.map((failure) => Object.freeze({
      kind: 'measurement',
      line_ref: failure.lineRef,
      reason: 'edible_basis_required',
      note: failure.message,
    })),
  ];
  const question = typeof data['consolidated_question'] === 'string'
    ? data['consolidated_question']
    : basisFailures[0]?.message ?? null;
  return { tools, pending, question, selected, selectedSources, selectedLineRefs, investigation, error: null };
}

export interface ShisoConversationState {
  readonly messages: readonly ShisoConversationMessage[];
  readonly proposals: readonly ShisoBoundProposal[];
  /**
   * Verified capability results retained for the whole conversation.
   *
   * Audit H-1: the turn loop used to hold ONE observation slot, so each tool
   * result erased the previous one and a later turn had no memory of earlier
   * verified work — "continue where you left off" restarted from nothing. These
   * are the APPLICATION's bounded summary strings, never model prose.
   */
  readonly findings: readonly ShisoCollectedFinding[];
}

export function initialShisoConversation(): ShisoConversationState {
  return {
    messages: Object.freeze([]),
    proposals: Object.freeze([]),
    findings: Object.freeze([]),
  };
}

/** Bounded, append-only, oldest-first-dropped conversation history. */
export function appendShisoMessage(
  state: ShisoConversationState,
  message: ShisoConversationMessage,
): ShisoConversationState {
  const messages = [...state.messages, message];
  return {
    messages: Object.freeze(
      messages.slice(Math.max(0, messages.length - SHISO_LIMITS.maxStoredMessages)),
    ),
    proposals: state.proposals,
    findings: state.findings,
  };
}

/**
 * Retains a verified finding, de-duplicating an identical result so a repeated
 * capability cannot crowd out newer work.
 */
export function recordFinding(
  state: ShisoConversationState,
  finding: ShisoCollectedFinding,
): ShisoConversationState {
  const key = `${finding.tool}|${finding.ok}|${finding.summary}`;
  const already = state.findings.some(
    (f) => `${f.tool}|${f.ok}|${f.summary}` === key,
  );
  const findings = already
    ? state.findings
    : Object.freeze([...state.findings, finding].slice(-MAX_RETAINED_FINDINGS));
  return { messages: state.messages, proposals: state.proposals, findings };
}

export interface ShisoNutritionTaskContinuityPort {
  /** The stored binding for this live conversation, if any. */
  readonly currentBinding: () => ShisoNutritionTaskBinding | null;
  /** The LIVE binding recomputed from current Vault/recipe/review state. */
  readonly liveBinding: () => ShisoNutritionTaskLiveContext | null;
  /** Invalidate the stored binding (cancellation / supersession / switch). */
  readonly clear: () => void;
  /** Record the model's semantic classification for this turn (diagnostic/update). */
  readonly observeTaskIntent?: (intent: ShisoTaskIntent | undefined) => void;
}

export interface ShisoTurnDeps {
  readonly network: NetworkAdapter;
  readonly context: ShisoConversationContext;
  readonly toolContext: ShisoToolContext;
  readonly signal?: AbortSignal;
  /**
   * SHISO-C1. A retry re-sends the user's already-retained message without
   * appending it a second time. It is only offered after a failed turn that
   * produced no successful mutation.
   */
  readonly retry?: boolean;
  /** Application-produced note about unsaved working changes. */
  readonly workingStateNote?: string;
  /** Trusted application-bound restrictions for the current objective turn. */
  readonly turnRestrictions?: ShisoTurnRestrictions;
  /** Trusted pending recipe-discovery objective confirmed by this follow-up. */
  readonly recipeDiscoveryObjective?: ShisoRecipeDiscoveryObjective;
  /** Trusted progress for a resumed discovery/import objective (candidates/runs). */
  readonly recipeDiscoveryResume?: ShisoRecipeDiscoveryProgress;
  /** Trusted UI policy; model prose cannot enable or override it. */
  readonly nutritionAuthority?: {
    readonly enabled: boolean;
  };
  /**
   * Application-owned task continuity port. The binding is verified before an
   * explicit Resume Nutrition action runs the existing bounded nutrition task;
   * model prose/classification never authorizes that transaction.
   */
  readonly nutritionTaskContinuity?: ShisoNutritionTaskContinuityPort;
  /**
   * TKC-NSR-01-F2: true only when the application's explicit Resume Nutrition
   * action started this turn. Never derived from user/model text.
   */
  readonly resumeNutritionTask?: boolean;
  /**
   * TKC-NSR-01-F3: true only when the application's bounded nutrition task
   * action started this turn. Never derived from user/model text.
   */
  readonly startNutritionTask?: boolean;
  /** Trusted owner approval for one normalized kitchen task. */
  readonly confirmKitchenTask?: (task: import('../core/shiso/protocol').ShisoKitchenTask) => Promise<boolean> | boolean;
  /**
   * Trusted application policy for a persisted, Vault-scoped standing grant.
   * This is never model prose or model-selected state. Returning true permits
   * this exact normalized task to execute without another confirmation.
   */
  readonly authorizeKitchenTask?: (task: import('../core/shiso/protocol').ShisoKitchenTask) => boolean;
  /** Read-only presentation of a real kitchen receipt. Never an authority. */
  readonly onKitchenTaskReceipt?: (
    receipt: import('./shisoKitchenTask').ShisoKitchenTaskReceipt,
  ) => void;
  /**
   * C1.7 S5: optional, read-only progress notifications for REAL engine steps.
   * No token-level or speculative updates; the UI must not imply streaming.
   */
  readonly onProgress?: (progress: ShisoTurnProgress) => void;
}

export interface ShisoTurnProgress {
  readonly kind: 'provider' | 'tool';
  readonly step: number;
  readonly tool?: string;
  readonly ok?: boolean;
}

/**
 * Builds the bounded continuation memory sent alongside the recent history.
 * It is deterministic (no extra provider call) and separates user statements,
 * model-generated prose, and verified application findings.
 */
export function buildShisoContinuation(
  state: ShisoConversationState,
  workingStateNote?: string,
  evidenceGap?: string,
  activeTask?: ShisoActiveTaskContinuation,
): ShisoConversationContinuation | undefined {
  const recentStart = Math.max(0, state.messages.length - SHISO_LIMITS.maxHistoryMessages);
  const older = state.messages.slice(0, recentStart);
  const earlierUserMessages = older
    .filter((message) => message.role === 'user')
    .slice(-SHISO_LIMITS.maxContinuationUserMessages)
    .map((message) => message.text.slice(0, SHISO_LIMITS.maxContinuationMessageChars));
  const earlierAssistantMessages = older
    .filter((message) => message.role === 'assistant')
    .slice(-SHISO_LIMITS.maxContinuationAssistantMessages)
    .map((message) => message.text.slice(0, SHISO_LIMITS.maxContinuationMessageChars));
  const verifiedFindings = state.findings.slice(-SHISO_LIMITS.maxContinuationFindings);
  const workingState = workingStateNote?.trim().slice(0, SHISO_LIMITS.maxContinuationWorkingStateChars);
  const boundedGap = evidenceGap?.trim().slice(0, SHISO_LIMITS.maxContinuationWorkingStateChars);
  const firstUserIndex = state.messages.findIndex((message) => message.role === 'user' && message.text.trim().length > 0);
  // The opening objective is useful only when it is genuinely older than the
  // current turn. On the first turn the current user message is already sent
  // separately; do not duplicate it into continuation memory.
  const openingObjective = firstUserIndex >= 0 && firstUserIndex < state.messages.length - 1
    ? state.messages[firstUserIndex]!.text.trim().slice(0, SHISO_LIMITS.maxContinuationMessageChars)
    : undefined;
  if (
    earlierUserMessages.length === 0 &&
    earlierAssistantMessages.length === 0 &&
    verifiedFindings.length === 0 &&
    !workingState &&
    !boundedGap &&
    !openingObjective &&
    activeTask === undefined
  ) {
    return undefined;
  }
  return Object.freeze({
    ...(openingObjective ? { opening_objective: openingObjective } : {}),
    earlier_user_messages: Object.freeze(earlierUserMessages),
    earlier_assistant_messages: Object.freeze(earlierAssistantMessages),
    verified_findings: Object.freeze(verifiedFindings.map((finding) => Object.freeze({
      ...finding,
      summary: finding.summary.slice(0, SHISO_LIMITS.maxContinuationFindingChars),
    }))),
    ...(workingState ? { working_state: workingState } : {}),
    ...(boundedGap ? { evidence_gap: boundedGap } : {}),
    ...(activeTask !== undefined ? { active_task: activeTask } : {}),
  });
}

export interface ShisoTurnOutcome {
  readonly ok: boolean;
  /** True means this turn was explicitly cancelled; it is not an AI failure. */
  readonly cancelled?: boolean;
  readonly state: ShisoConversationState;
  /** The assistant's final message, when the turn completed. */
  readonly message: string | null;
  /** Bounded status for the UI. Never a raw provider exception. */
  readonly status: string | null;
  /** The capabilities actually executed, in order, for transparency. */
  readonly toolsUsed: readonly string[];
  /** Structured application-owned discovery workflow result, when applicable. */
  readonly recipeDiscoveryWorkflow?: ShisoRecipeDiscoveryWorkflowOutcome;
  /**
   * TKC-NSR-01-F2: a live pending nutrition task was not resumed because this
   * turn had no application-owned continuation authority. The UI may offer the
   * explicit Resume Nutrition action bound to the verified pending task.
   */
  readonly nutritionTaskResumeAvailable?: boolean;
  /**
   * TKC-NSR-01-F3: no live pending binding exists, but an unauthorized nutrition
   * execution attempt was denied. The UI may offer the bounded application-
   * owned Start Nutrition Task action for the active recipe.
   */
  readonly nutritionTaskStartAvailable?: boolean;
}

function boundContext(context: ShisoConversationContext): ShisoConversationContext {
  return {
    recipe: context.recipe,
    nutrition: context.nutrition,
    ...(context.draft !== undefined ? { draft: context.draft } : {}),
    ...(context.measurementPreference !== undefined
      ? { measurementPreference: context.measurementPreference }
      : {}),
    recipeKey: context.recipeKey,
    sessionIdentity: context.sessionIdentity,
  };
}

function bindProposals(
  proposals: readonly ShisoProposal[],
  context: ShisoConversationContext,
): ShisoBoundProposal[] {
  const recipeKey = context.recipeKey;
  const sessionIdentity = context.sessionIdentity;
  if (recipeKey === null || sessionIdentity === null) return [];
  return proposals.map((proposal, index) => ({
    proposal_id: `${recipeKey}:${index}:${proposal.line_ref}`,
    proposal_version: SHISO_PROPOSAL_VERSION,
    recipe_key: recipeKey,
    session_identity: sessionIdentity,
    catalog_digest: '',
    bundle_release: '',
    proposal,
  }));
}

/**
 * The bounded, application-produced one-line account of an observation. Uses
 * the failure message when the capability did not succeed, so a failure is still
 * reported as a finding rather than silently dropped.
 */
function observationSummary(observation: ShisoObservation): string {
  if (observation.ok) return observation.summary.slice(0, 400);
  const failure = observation as { readonly message?: unknown };
  const text = typeof failure.message === 'string' ? failure.message : 'That capability did not succeed.';
  return text.slice(0, 400);
}

/**
 * Canonical JSON with sorted object keys, so the SAME capability request is
 * recognized even when a provider re-orders fields between attempts. Arrays keep
 * their order because order is meaningful for edits and line references.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Stable signature for a capability request, used to detect repeated work. */
function toolSignature(args: ShisoToolArgs): string {
  return `${args.tool}:${canonicalJson(args)}`;
}

/**
 * ACI-01-F2: a mutation failure is bound to the exact authorized operation —
 * recipe identity, capability, target line and intended mutation — so an
 * unrelated later success can never be treated as its recovery.
 */
function operationSignature(recipeKey: string | null, args: ShisoToolArgs): string {
  return `${recipeKey ?? ''}\u0000${toolSignature(args)}`;
}

/**
 * Requested target scope for an operation. This is scope only and never
 * establishes progress; it is compared with verified effects through the
 * shared objective-relevance rule.
 */
function requestedOperationTargets(args: ShisoToolArgs): readonly string[] {
  const targets = new Set<string>();
  if (args.tool === 'apply_ingredient_edits') {
    for (const edit of Array.isArray(args.edits) ? args.edits : []) {
      if (typeof edit?.line_ref === 'string' && edit.line_ref.length > 0) targets.add(edit.line_ref);
    }
  } else if (args.tool === 'correct_nutrition_ingredient' || args.tool === 'select_usda_nutrition_source') {
    if (typeof args.line_ref === 'string' && args.line_ref.length > 0) targets.add(args.line_ref);
  } else if (args.tool === 'apply_nutrition_corrections') {
    for (const ref of Array.isArray(args.line_refs) ? args.line_refs : []) {
      if (typeof ref === 'string' && ref.length > 0) targets.add(ref);
    }
  }
  return Object.freeze([...targets]);
}

function appliedLineRefs(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const lineRef = entry !== null && typeof entry === 'object'
      ? (entry as { readonly line_ref?: unknown }).line_ref
      : undefined;
    return typeof lineRef === 'string' && lineRef.length > 0 ? [lineRef] : [];
  });
}

/**
 * The VERIFIED line-level effects an operation actually produced. Requested
 * targets are never evidence. A refused item contributes nothing; a recipe-wide
 * Apply/Save contributes only its actual applied/resolved lines.
 */
function operationTargets(args: ShisoToolArgs, observation: ShisoObservation): readonly string[] {
  if (!observation.ok) return Object.freeze([]);
  const data = observation.data;
  const targets = new Set<string>();
  switch (args.tool) {
    case 'apply_ingredient_edits':
      for (const ref of appliedLineRefs(data['applied'])) targets.add(ref);
      break;
    case 'apply_nutrition_corrections':
      // Target coverage comes only from the owner's verified `applied` items.
      // `changes` may describe a refused transition and never supplies credit.
      for (const ref of appliedLineRefs(data['applied'])) targets.add(ref);
      break;
    case 'correct_nutrition_ingredient':
      // The owner's receipt verifies the authored line changed AND supplies
      // the replacement revision's new reference. Both identities are real
      // verified effects, not requested scope.
      if (typeof args.line_ref === 'string' && args.line_ref.length > 0) targets.add(args.line_ref);
      if (typeof data['line_ref'] === 'string' && data['line_ref'].length > 0) targets.add(data['line_ref']);
      break;
    case 'select_usda_nutrition_source':
      if (data['changed'] === true && typeof data['line_ref'] === 'string' && data['line_ref'].length > 0) {
        targets.add(data['line_ref']);
      }
      break;
    case 'apply_nutrition_review':
      if (data['applied'] === true) {
        for (const ref of appliedLineRefs(data['applied_line_refs'])) targets.add(ref);
      }
      break;
    case 'save_working_recipe':
      if (data['saved'] === true) {
        for (const ref of appliedLineRefs(data['resolved_line_refs'])) targets.add(ref);
      }
      break;
    default:
      break;
  }
  return Object.freeze([...targets]);
}

/** One requested ingredient mutation and the outcome the owner reported. */
interface OperationItemAttempt {
  readonly lineRef: string;
  readonly mutation: string;
  readonly status: 'applied' | 'refused' | 'failed';
  readonly message: string | null;
}

/**
 * One EXECUTED capability, bound to the recipe identity and working revision it
 * was requested against. The cache dedupes requests; this ledger is the record
 * of what actually happened, including per-item batch outcomes.
 */
interface OperationAttempt {
  readonly sequence: number;
  /** Authoritative operation identity: bound recipe + exact capability request. */
  readonly signature: string;
  /** The target recipe the application actually requested the operation against. */
  readonly recipeKey: string | null;
  readonly tool: string;
  /** The requested target scope. Scope only; never evidence. */
  readonly requestedTargets: ReadonlyArray<string>;
  /** The line-level effects the owner VERIFIED; never the requested scope. */
  readonly targets: ReadonlyArray<string>;
  /** The working revision the request intended to change (or persist). */
  readonly revision: number;
  readonly observation: ShisoObservation;
  readonly items: ReadonlyArray<OperationItemAttempt>;
}

const EDIT_MUTATION_FIELDS = ['new_text', 'new_name', 'new_amount', 'new_unit', 'new_preparation'] as const;

/** The mutation a requested edit actually asks for, ignoring field order and empty fields. */
function editMutationKey(edit: Record<string, unknown>): string {
  const mutation: Record<string, unknown> = {};
  for (const field of EDIT_MUTATION_FIELDS) {
    const value = edit[field];
    // Empty strings are how structured providers encode "not provided"; the
    // edit normalizer drops them, so the key must too.
    if (value === undefined || value === null || value === '') continue;
    mutation[field] = value;
  }
  return canonicalJson(mutation);
}

function operationItemKey(item: OperationItemAttempt): string {
  return `${item.lineRef}\u0000${item.mutation}`;
}

/**
 * True only when an executed capability actually changed relevant application
 * state. A successful invocation is not a mutation: a no-op Save, a zero-item
 * correction batch, a read, or an unrelated operation must not establish
 * objective progress. The observation receipts are the authority.
 */
function operationChangedState(attempt: OperationAttempt): boolean {
  if (!attempt.observation.ok) return false;
  const data = attempt.observation.data;
  switch (attempt.tool) {
    case 'apply_ingredient_edits':
      return (typeof data['applied_count'] === 'number' && data['applied_count'] > 0)
        || (Array.isArray(data['applied']) && data['applied'].length > 0);
    case 'apply_nutrition_corrections':
      // Only VERIFIED applied items change state. `changes` can describe a
      // refused transition that was never dispatched, so it is not a receipt.
      return (typeof data['applied_count'] === 'number' && data['applied_count'] > 0)
        || (Array.isArray(data['applied']) && data['applied'].length > 0);
    case 'apply_nutrition_review':
      return data['applied'] === true;
    case 'save_working_recipe':
      return data['saved'] === true;
    case 'correct_nutrition_ingredient':
      // A successful correction changes the working recipe/review revision.
      // Its observation is the owner's verified receipt.
      return data['working_unsaved'] === true || data['recalculation'] !== undefined;
    case 'select_usda_nutrition_source':
      return data['changed'] === true;
    case 'create_recipe_draft':
      return data['created'] === true || data['updated'] === true || data['saved'] === true;
    default:
      return false;
  }
}

/** The scope of the current objective. An empty target list is recipe-wide. */
interface VerifiedObjectiveScope {
  readonly recipeKey: string | null;
  readonly targets: ReadonlyArray<string>;
}

/**
 * Completion established by an authoritative domain receipt. A correction
 * receipt that reports full review coverage has verified every ingredient line,
 * including any targeted line, even when that batch did not itself apply an
 * item for the target.
 */
function receiptEstablishesFulfillment(entry: OperationAttempt): boolean {
  if (!entry.observation.ok || entry.tool !== 'apply_nutrition_corrections') return false;
  const after = entry.observation.data['resolved_count'];
  const total = entry.observation.data['total_count'];
  return typeof after === 'number' && typeof total === 'number' && total > 0 && after >= total;
}

/**
 * THE shared verified-effect relevance rule for the current operation and the
 * historical ledger. Requested targets are scope only.
 *
 * - A receipt for another recipe never counts.
 * - An authoritative full-coverage receipt establishes fulfillment.
 * - Otherwise the owner must have verified an actual state change.
 * - An empty verified effect set is never a wildcard.
 * - A recipe-wide objective accepts any concrete verified effect.
 * - A targeted objective requires an intersecting verified effect.
 */
function receiptEstablishesObjectiveProgress(
  entry: OperationAttempt,
  scope: VerifiedObjectiveScope,
  fulfillment = false,
): boolean {
  if (entry.recipeKey !== scope.recipeKey) return false;
  // `fulfillment` is supplied only by the callers that hold the CURRENT
  // authoritative receipt. A stale earlier full-coverage batch is not proof
  // that a later revision is still complete.
  if (fulfillment) return true;
  if (!operationChangedState(entry)) return false;
  if (entry.targets.length === 0) return false;
  if (scope.targets.length === 0) return true;
  return entry.targets.some((target) => scope.targets.includes(target));
}

/** The latest requested targeted scope in this turn, if any. */
function latestTargetedObjective(attempts: readonly OperationAttempt[]): VerifiedObjectiveScope | null {
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const entry = attempts[index]!;
    if (entry.requestedTargets.length > 0) {
      return Object.freeze({ recipeKey: entry.recipeKey, targets: entry.requestedTargets });
    }
  }
  return null;
}

/**
 * Per-item outcomes for an ingredient batch. A batch `ok: true` means at least
 * one edit was applied, NOT that every requested edit was: each item is marked
 * from the owner's applied/refused lists so a refusal is never folded into a
 * blanket success (and a later exact retry can clear it).
 */
function operationItems(args: ShisoToolArgs, observation: ShisoObservation): ReadonlyArray<OperationItemAttempt> {
  if (args.tool !== 'apply_ingredient_edits') return [];
  const edits = (args as { readonly edits?: unknown }).edits;
  if (!Array.isArray(edits)) return [];
  const requested = edits
    .filter((edit): edit is Record<string, unknown> => edit !== null && typeof edit === 'object')
    .map((edit) => ({
      lineRef: typeof edit['line_ref'] === 'string' ? edit['line_ref'] : '',
      mutation: editMutationKey(edit),
    }));
  if (!observation.ok) {
    const message = (observation as Extract<ShisoObservation, { ok: false }>).message;
    return requested.map((entry) => Object.freeze({
      ...entry,
      status: 'failed' as const,
      message,
    }));
  }
  const data = observation.data;
  const applied = new Set<string>();
  for (const item of Array.isArray(data['applied']) ? data['applied'] : []) {
    const lineRef = item !== null && typeof item === 'object' ? (item as { line_ref?: unknown }).line_ref : undefined;
    if (typeof lineRef === 'string') applied.add(lineRef);
  }
  const refused = new Map<string, string>();
  for (const item of Array.isArray(data['refused']) ? data['refused'] : []) {
    if (item === null || typeof item !== 'object') continue;
    const lineRef = (item as { line_ref?: unknown }).line_ref;
    const message = (item as { message?: unknown }).message;
    if (typeof lineRef === 'string') {
      refused.set(lineRef, typeof message === 'string' && message.length > 0
        ? message
        : 'The batch did not apply this edit.');
    }
  }
  return requested.map((entry) => Object.freeze({
    ...entry,
    status: applied.has(entry.lineRef) ? 'applied' as const : 'refused' as const,
    message: applied.has(entry.lineRef)
      ? null
      : refused.get(entry.lineRef) ?? 'The batch did not apply this edit.',
  }));
}

/**
 * A prerequisite that every dependent capability needs.
 *
 * H-1F: when the USDA bundle is not loaded, EVERY nutrition capability fails
 * with the same message. The old loop treated each as an independent step, so
 * one missing bundle cost three or four full model round-trips before the turn
 * died on its budget having told the user nothing. Recording the block here lets
 * the loop refuse dependent capabilities immediately and immediately render the
 * deterministic recovery instruction instead.
 */
export interface ShisoBlock {
  readonly reason: string;
  readonly recovery: string;
  /** Capabilities that cannot run until this is resolved. */
  readonly blocked: ReadonlyArray<ShisoToolName>;
}

/** Capabilities that all require a loaded USDA session. */
const USDA_DEPENDENT_TOOLS: ReadonlySet<string> = new Set([
  'search_usda_foods',
  'inspect_usda_food',
  'select_usda_nutrition_source',
  'investigate_ingredient_amount',
  'investigate_unresolved_ingredients',
  'run_nutrition_analysis',
  'get_nutrition_review',
  // H-2: the deterministic correction pass reads the authenticated review, so it
  // shares the same prerequisite. Editing/saving the RECIPE does not.
  'apply_nutrition_corrections',
  // NUT-INTEL-01-F1: a nutrition-specific authored-line correction must be able
  // to recalculate against an authenticated review.
  'correct_nutrition_ingredient',
]);

/**
 * Runs ONE user turn to completion, executing every requested capability locally
 * and returning a final assistant message plus inspectable proposals.
 *
 * Audit H-1 changed three things about this loop:
 *
 *  1. FINDINGS ACCUMULATE. Every verified observation is retained for the turn
 *     and for the conversation. Previously only the latest observation survived,
 *     so each new tool result erased the last and nothing could ever be reported.
 *  2. A TURN ALWAYS ENDS IN A REPORT. When the model or the tool budget runs out,
 *     one final request is made with `finalize`, carrying the collected findings
 *     and instructing the model to answer with them. A turn can no longer end in
 *     "here is what I found so far" with nothing found.
 *  3. REPEATED WORK IS SERVED FROM CACHE. An identical capability request within
 *     the same turn returns the observation already obtained instead of consuming
 *     budget, which is what let the loop spin.
 *
 * H-1F changed two more:
 *
 *  4. PREREQUISITES SHORT-CIRCUIT. Once a blocking prerequisite is known, every
 *     capability that depends on it is refused locally without spending another
 *     model call. The human test lost ~30 seconds and its entire reasoning budget
 *     to three consecutive failures caused by one missing prerequisite.
 *
 *  5. DELIVERY NEVER DEPENDS ON THE PROVIDER. If the model cannot answer — it
 *     timed out, rate-limited, or the turn finalized with no reply — the report
 *     is rendered DETERMINISTICALLY from the findings already in hand. Real USDA
 *     records and real gram weights are never withheld because the provider was
 *     slow.
 *
 * On any failure the collected findings are RETAINED, so a later message can
 * genuinely continue from verified work instead of restarting.
 */
/** User-facing capability names for deterministic recovery reports. */
const SHISO_HUMAN_TOOL_LABELS: Readonly<Record<string, string>> = Object.freeze({
  get_kitchen_context: 'kitchen check',
  propose_kitchen_task: 'kitchen task',
  get_current_recipe: 'recipe read',
  get_vault_status: 'Vault check',
  get_vault_index: 'Vault index',
  search_vault_recipes: 'Vault search',
  get_vault_recipe: 'recipe read',
  select_vault_recipe: 'recipe selection',
  investigate_vault_recipes: 'Vault investigation',
  inventory_vault_images: 'image inventory',
  generate_recipe_image: 'image request',
  localize_recipe_images: 'image localization',
  load_usda_catalog: 'nutrition catalog',
  get_nutrition_review: 'nutrition review',
  get_branded_evidence: 'nutrition evidence',
  search_usda_foods: 'food search',
  inspect_usda_food: 'food record',
  investigate_ingredient_amount: 'ingredient investigation',
  investigate_unresolved_ingredients: 'ingredient investigation',
  run_nutrition_analysis: 'nutrition analysis',
  complete_nutrition: 'nutrition completion',
  get_capability_status: 'capability check',
  research_culinary: 'culinary research',
  discover_recipes: 'recipe discovery',
  import_recipe: 'recipe import',
  apply_ingredient_edits: 'recipe edit',
  scale_recipe: 'recipe scaling',
  correct_nutrition_ingredient: 'ingredient correction',
  apply_nutrition_corrections: 'nutrition correction',
  select_usda_nutrition_source: 'nutrition source selection',
  set_cooking_adjustment: 'cooking adjustment',
  apply_nutrition_review: 'nutrition apply',
  save_working_recipe: 'recipe save',
  create_recipe_draft: 'recipe draft',
  update_meal_plan: 'meal-plan update',
  prepare_shopping_list: 'shopping-list preparation',
  start_cooking_mode: 'Cooking Mode',
  manage_timer: 'timer change',
});

function humanShisoToolLabel(tool: string): string {
  return SHISO_HUMAN_TOOL_LABELS[tool] ?? 'kitchen action';
}

/**
 * True only when the current user message explicitly asks to select/open or
 * otherwise activate a recipe (including a concrete recipe task). Relationship
 * comparison/research prompts without such a request are read-only and must
 * not change the owner's active recipe.
 */
function explicitlyRequestsRecipeSelection(message: string): boolean {
  const text = message.normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (/\b(?:do not|don't|dont|never|without|no|avoid)\b[^.!?;]{0,50}\b(?:select|choose|pick|open|switch|bind|activate|change)\b/i.test(text)) {
    return false;
  }
  return /\b(?:select|choose|pick|open|switch(?:\s+to)?|bind|focus|bring\s+up|make\b[^.!?]{0,30}\b(?:active|current)|set\b[^.!?]{0,30}\b(?:active|current|selected)|use\s+(?:this|that|it|the\s+(?:best|first|selected|active|current|recipe|dish|one))|show(?:\s+me)?\s+(?:the\s+|this\s+|that\s+)?(?:recipe|dish|one)|display\s+(?:the\s+|this\s+|that\s+)?(?:recipe|dish|one)|cook|apply|save|edit|change|modify|scale|correct|generate\s+(?:an?\s+)?image|localize|replace)\b/i.test(text);
}

/**
 * Read-only availability information for the model. The browser remains the
 * authority: a tool listed here is still validated and may fail closed. The
 * point is to stop the model from guessing about ports that are not mounted on
 * this surface.
 */
function availableShisoTools(ctx: ShisoToolContext): readonly ShisoToolName[] {
  const tools = new Set<ShisoToolName>(['get_capability_status']);
  // Do not call a Vault capability here: availability inspection must not bind
  // or consume the turn's live Vault authority. The recipe context is enough.
  if (ctx.recipe !== null) tools.add('get_current_recipe');
  if (ctx.vault !== undefined && ctx.turnRestrictions?.prohibitVaultAccess !== true) {
    tools.add('get_vault_status');
    if (ctx.vault.indexRecipes !== undefined) tools.add('get_vault_index');
    tools.add('search_vault_recipes');
    tools.add('get_vault_recipe');
    tools.add('select_vault_recipe');
    if (ctx.vault.investigateRecipes !== undefined) tools.add('investigate_vault_recipes');
    if (ctx.vault.inventoryImages !== undefined) tools.add('inventory_vault_images');
  }
  if (ctx.kitchen !== undefined) {
    tools.add('get_kitchen_context');
    tools.add('propose_kitchen_task');
    tools.add('update_meal_plan');
    tools.add('prepare_shopping_list');
    tools.add('start_cooking_mode');
    tools.add('manage_timer');
  }
  if (ctx.generateRecipeImage !== undefined) tools.add('generate_recipe_image');
  if (ctx.localizeRecipeImages !== undefined) tools.add('localize_recipe_images');
  if (ctx.loadBundle !== undefined) tools.add('load_usda_catalog');
  if (ctx.session !== null) {
    tools.add('search_usda_foods');
    tools.add('inspect_usda_food');
  }
  if (ctx.nutrition !== null || ctx.getSavedNutritionRecipe !== undefined) {
    // A saved Advanced Nutrition block is readable without opening or
    // initializing the live review. The tool itself distinguishes saved,
    // working and absent state; no analysis or mutation is implied.
    tools.add('get_nutrition_review');
  }
  if (ctx.nutrition !== null) {
    tools.add('get_branded_evidence');
    tools.add('investigate_ingredient_amount');
    tools.add('investigate_unresolved_ingredients');
  }
  if (ctx.applyNutritionSourceSelection !== undefined) tools.add('select_usda_nutrition_source');
  if (ctx.applyNutritionCookingAdjustment !== undefined) tools.add('set_cooking_adjustment');
  if (ctx.runAnalysis !== undefined) tools.add('run_nutrition_analysis');
  if (ctx.runAiNutrition !== undefined && ctx.acceptNutritionContributions !== undefined) tools.add('complete_nutrition');
  if (ctx.researchCulinary !== undefined) tools.add('research_culinary');
  if (ctx.discoverRecipes !== undefined) tools.add('discover_recipes');
  if (ctx.importRecipe !== undefined) tools.add('import_recipe');
  if (ctx.applyIngredientEdits !== undefined) tools.add('apply_ingredient_edits');
  if (ctx.scaleRecipe !== undefined) tools.add('scale_recipe');
  if (ctx.correctNutritionIngredient !== undefined) tools.add('correct_nutrition_ingredient');
  if (ctx.applyNutritionCorrections !== undefined) tools.add('apply_nutrition_corrections');
  if (ctx.applyNutritionReview !== undefined) tools.add('apply_nutrition_review');
  if (ctx.saveWorkingRecipe !== undefined) tools.add('save_working_recipe');
  if (ctx.createRecipeDraft !== undefined) tools.add('create_recipe_draft');
  return Object.freeze([...tools]);
}

/** The model may retain revisions/action keys; user-facing recovery prose may not. */
function sanitizeTaskEvidenceForUser(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^\s*(?:plan_revision|shopping_revision):/i.test(line))
    .map((line) => line
      .replace(/^\s*update_meal_plan:/i, 'meal-plan update:')
      .replace(/^\s*prepare_shopping_list:/i, 'shopping-list preparation:')
      .replace(/^\s*start_cooking_mode:/i, 'Cooking Mode:')
      .replace(/^\s*manage_timer\b/i, 'timer change'))
    .join('\n');
}

export async function runShisoConversationTurn(
  deps: ShisoTurnDeps,
  state: ShisoConversationState,
  userMessage: string,
): Promise<ShisoTurnOutcome> {
  const cancelled = (state: ShisoConversationState, toolsUsed: readonly string[] = []): ShisoTurnOutcome => ({
    ok: false, cancelled: true, state, message: null, status: null, toolsUsed,
  });
  if (deps.signal?.aborted) return cancelled(state);
  const trimmed = userMessage.trim().slice(0, SHISO_LIMITS.maxUserMessageChars);
  if (trimmed.length === 0) {
    return {
      ok: false,
      state,
      message: null,
      status: 'Type a question for Shiso.',
      toolsUsed: [],
    };
  }

  /**
   * R1-2: current explicit user restrictions narrow any standing kitchen grant
   * for the entire objective (all decisions and retries). Derived from the raw
   * user message before model execution; the model cannot alter it.
   */
  const kitchenTurnAuthority = classifyKitchenTurnAuthority(trimmed);
  const freshRecipeDiscoveryObjective = createRecipeDiscoveryObjective(trimmed);
  const activeRecipeDiscoveryObjective = deps.recipeDiscoveryObjective
    ?? freshRecipeDiscoveryObjective
    ?? null;
  const turnRestrictions = mergeTurnRestrictions(
    classifyTurnRestrictions(trimmed),
    deps.turnRestrictions,
    activeRecipeDiscoveryObjective?.turn_restrictions,
  );
  const readOnlyRelationshipSelectionBlocked = requestedVaultRelationshipMode(trimmed) !== null
    && !explicitlyRequestsRecipeSelection(trimmed);
  const restrictedToolContext = contextualToolContext(deps.toolContext, {
    turnRestrictions,
    suppressVaultBackedRecipe: turnRestrictions.prohibitVaultAccess
      && deps.context.recipe === null
      && (deps.context.draft === undefined || deps.context.draft === null),
  });
  if (restrictedToolContext !== deps.toolContext) {
    deps = { ...deps, toolContext: restrictedToolContext };
  }
  // Automated discovery candidates must extract completely (ingredients and
  // cooking instructions) before they can be presented as a complete import or
  // automatically saved. Direct owner URLs/manual imports may still preserve an
  // incomplete working draft for deliberate review.
  const automaticCandidateImport = activeRecipeDiscoveryObjective !== null
    && !activeRecipeDiscoveryObjective.intent.directUrl
    && activeRecipeDiscoveryObjective.import_target?.url === undefined;
  if (automaticCandidateImport) {
    deps = { ...deps, toolContext: withRecipeImportPolicy(deps.toolContext, true) };
  }
  let working: ShisoConversationState = deps.retry === true
    ? state
    : appendShisoMessage(state, { role: 'user', text: trimmed });
  const toolsUsed: string[] = [];
  /** A stale kitchen proposal may refresh live context at most twice per turn. */
  let kitchenRecoveryReads = 0;
  let kitchenRecoveryPending = false;
  /** Verified findings gathered during THIS turn. */
  const collected: ShisoCollectedFinding[] = [];
  /** tool signature -> observation already obtained this turn. */
  const cache = new Map<string, ShisoObservation>();
  /**
   * ACI-01-F2: cache keys include the bound recipe identity so a failure and a
   * success can only be compared as the SAME operation within this turn.
   */
  const signatureFor = (args: ShisoToolArgs): string => operationSignature(deps.context.recipeKey, args);
  /**
   * ACI-01-F2: the working-copy revision. It advances after every successful
   * state change, so an attempt can be bound to the working revision it
   * actually intended to mutate. A later Apply on a different revision is a
   * different operation, not a recovery of an earlier failure.
   */
  let workingRevision = 0;
  /**
   * Persistence is revision-bound. A Save after the working copy changed is a
   * NEW intended persistence outcome, not a replay of the earlier request, so
   * it must execute against the new revision instead of serving a cached
   * observation from the old one.
   */
  const cacheKeyFor = (args: ShisoToolArgs): string => {
    const signature = signatureFor(args);
    return args.tool === 'save_working_recipe'
      ? `${signature}\u0000revision:${workingRevision}`
      : signature;
  };
  const liveNutritionExecutionContext = (): ShisoNutritionTaskLiveContext => {
    const portLive = deps.nutritionTaskContinuity?.liveBinding() ?? null;
    if (portLive !== null) return portLive;
    const recipeKey = deps.context.recipeKey ?? '';
    const sessionIdentity = deps.context.sessionIdentity ?? '';
    const nutrition = deps.toolContext.nutrition;
    return {
      conversationKey: recipeKey.length > 0 ? recipeKey : `surface:${sessionIdentity || 'local'}`,
      conversationGeneration: 0,
      vaultId: 'surface:local',
      vaultScope: 'surface:local',
      vaultLifecycle: 'surface:local',
      recipeIdentity: recipeKey,
      recipeKey,
      sessionIdentity,
      reviewIdentity: nutrition?.reviewIdentity ?? '',
      reviewRevision: nutrition?.reviewRevision ?? '',
      cardReviewRevision: '',
      recipeDigest: nutrition?.recipeDigest ?? '',
      savedNutritionFingerprint: 'surface:local',
      workingRecipeRevision: 'surface:local',
    };
  };
  const resolveTrustedNutritionScopes = (): readonly ShisoNutritionOperationScope[] => {
    const scopes = new Set<ShisoNutritionOperationScope>();
    const add = (values: readonly ShisoNutritionOperationScope[]): void => {
      for (const value of values) scopes.add(value);
    };
    if (resumeNutritionRequestAuthorized || startNutritionTaskAuthorized) {
      add(SHISO_NUTRITION_FULL_TASK_SCOPES);
      return [...scopes];
    }
    const operationKind = classifyNutritionOperationRequest(trimmed);
    if (operationKind === 'read') add(SHISO_NUTRITION_READ_SCOPES);
    else if (operationKind === 'correct') add(SHISO_NUTRITION_CORRECT_SCOPES);
    else if (operationKind === 'apply') add(SHISO_NUTRITION_APPLY_SCOPES);
    else if (operationKind === 'analyze' || operationKind === 'complete' || operationKind === 'update') {
      add(SHISO_NUTRITION_FULL_TASK_SCOPES);
    }
    if (requestsEstimatedNutrition(trimmed)) add(SHISO_NUTRITION_FULL_TASK_SCOPES);
    if (requestsAffirmativeNutritionApply(trimmed)) add(SHISO_NUTRITION_APPLY_SCOPES);
    if (
      exactCorrectionIntents(trimmed, deps.toolContext).length > 0
      || /^(?:please\s+)?(?:correct|change|replace|update)\b/i.test(trimmed)
    ) {
      add(SHISO_NUTRITION_CORRECT_SCOPES);
    }
    if (requestsManualUsdaChoice(trimmed)) add(['read', 'source']);
    if (requestsCookingRetentionEstimate(trimmed)) add(SHISO_NUTRITION_FULL_TASK_SCOPES);
    if (classifySaveIntent(trimmed).authorized) add(SHISO_NUTRITION_APPLY_SCOPES);
    return [...scopes];
  };
  const continuityPort = deps.nutritionTaskContinuity;
  const resumeBinding = continuityPort?.currentBinding() ?? null;
  const resumeLive = continuityPort?.liveBinding() ?? null;
  const resumeNutritionRequestAuthorized = deps.resumeNutritionTask === true
    && resumeBinding !== null
    && resumeLive !== null
    && sameNutritionTaskBinding(resumeBinding, resumeLive)
    && nutritionContinuationPending(deps.toolContext).pending
    && !turnRestrictions.readOnly
    && !turnRestrictions.prohibitWorkingReviewMutation
    && !turnRestrictions.prohibitVaultAccess;
  const startNutritionTaskAuthorized = deps.startNutritionTask === true
    && deps.toolContext.recipe !== null
    && !turnRestrictions.readOnly
    && !turnRestrictions.prohibitWorkingReviewMutation
    && !turnRestrictions.prohibitVaultAccess;
  const applicationOrdinarySaveAuthorized = classifySaveIntent(trimmed).authorized
    || activeRecipeDiscoveryObjective?.intent.saveToVault === true;
  const requestedNutritionScopes = resolveTrustedNutritionScopes();
  const initialNutritionLive = liveNutritionExecutionContext();
  const nutritionAuthoritySequence = ++nutritionExecutionAuthoritySequence;
  const nutritionExecutionAuthority: ShisoNutritionExecutionAuthority | null = requestedNutritionScopes.length > 0
    ? createNutritionExecutionAuthority({
        authorityId: `nutrition-authority:${nutritionAuthoritySequence}`,
        source: resumeNutritionRequestAuthorized
          ? 'resume_nutrition_task'
          : startNutritionTaskAuthorized
            ? 'application_nutrition_action'
            : 'user_nutrition_request',
        turnId: `nutrition-turn:${nutritionAuthoritySequence}`,
        live: initialNutritionLive,
        scopes: requestedNutritionScopes,
      })
    : null;
  let nutritionAuthorityRevoked = false;
  let nutritionStateChangedByAuthority = false;
  const verifyNutritionExecution = (tool: string): { readonly ok: boolean; readonly message?: string } => {
    if (nutritionAuthorityRevoked) {
      return { ok: false, message: 'The nutrition task was cancelled or superseded; nothing was changed or saved.' };
    }
    const required = requiredNutritionExecutionScopes(tool, deps.toolContext);
    if (required === null) return { ok: true };
    if (!authorityCoversNutritionScopes(nutritionExecutionAuthority, required)) {
      return {
        ok: false,
        message: 'This nutrition operation is not authorized by an application-owned current-turn nutrition task. Nothing was applied or saved; nothing was changed.',
      };
    }
    if (deps.nutritionTaskContinuity !== undefined) {
      const liveNow = deps.nutritionTaskContinuity.liveBinding();
      if (liveNow === null) {
        return {
          ok: false,
          message: 'The active nutrition task context is no longer live. Nothing was applied or saved; nothing was changed.',
        };
      }
      const matches = nutritionStateChangedByAuthority
        ? sameNutritionExecutionIdentity(nutritionExecutionAuthority!, liveNow)
        : sameNutritionExecutionRevision(nutritionExecutionAuthority!, liveNow);
      if (!matches) {
        return {
          ok: false,
          message: 'The active conversation, Vault, recipe, review, or working state changed; the nutrition task authorization is no longer current. Nothing was applied or saved; nothing was changed.',
        };
      }
    }
    return { ok: true };
  };
  const noteNutritionExecution = (tool: string, observation: ShisoObservation): void => {
    if (observation.ok && isNutritionExecutionStateChangingTool(tool)) {
      nutritionStateChangedByAuthority = true;
    }
  };
  deps = {
    ...deps,
    toolContext: withNutritionExecutionBoundary(
      deps.toolContext,
      verifyNutritionExecution,
      noteNutritionExecution,
      applicationOrdinarySaveAuthorized,
    ),
  };
  let transientNutritionAuthoritySequence = 0;
  const withScopedNutritionAuthority = (
    scopes: readonly ShisoNutritionOperationScope[],
    source: ShisoNutritionExecutionSource = 'application_nutrition_action',
  ): ShisoToolContext => {
    const live = liveNutritionExecutionContext();
    transientNutritionAuthoritySequence += 1;
    const transientAuthority = createNutritionExecutionAuthority({
      authorityId: `nutrition-transient:${nutritionAuthoritySequence}:${transientNutritionAuthoritySequence}`,
      source,
      turnId: `nutrition-turn:${nutritionAuthoritySequence}`,
      live,
      scopes,
    });
    let stateChanged = false;
    const verify = (tool: string): { readonly ok: boolean; readonly message?: string } => {
      const required = requiredNutritionExecutionScopes(tool, deps.toolContext);
      if (required === null) return { ok: true };
      if (!authorityCoversNutritionScopes(transientAuthority, required)) {
        return { ok: false, message: 'This bounded application nutrition action does not authorize that operation. Nothing was applied or saved; nothing was changed.' };
      }
      if (deps.nutritionTaskContinuity !== undefined) {
        const liveNow = deps.nutritionTaskContinuity.liveBinding();
        if (liveNow !== null) {
          const matches = stateChanged
            ? sameNutritionExecutionIdentity(transientAuthority, liveNow)
            : sameNutritionExecutionRevision(transientAuthority, liveNow);
          if (!matches) {
            return { ok: false, message: 'The active conversation, Vault, recipe, or review changed before the bounded nutrition action could run. Nothing was applied or saved; nothing was changed.' };
          }
        }
      }
      return { ok: true };
    };
    return withNutritionExecutionBoundary(
      deps.toolContext,
      verify,
      (tool, observation) => {
        if (observation.ok && isNutritionExecutionStateChangingTool(tool)) stateChanged = true;
      },
    );
  };
  const activeNutritionTaskForPrompt = (): ShisoActiveTaskContinuation | undefined => {
    if (nutritionExecutionAuthority === null) return undefined;
    const continuity = deps.nutritionTaskContinuity;
    const binding = continuity?.currentBinding() ?? null;
    const live = continuity?.liveBinding() ?? null;
    if (binding === null || live === null || !sameNutritionTaskBinding(binding, live)) return undefined;
    if (!nutritionContinuationPending(deps.toolContext).pending) return undefined;
    return Object.freeze({
      kind: 'nutrition_completion' as const,
      task_id: binding.taskId,
      pending_summary: nutritionTaskPendingSummary(deps.context.nutrition),
    });
  };
  const livePendingNutritionBinding = (): boolean => {
    const continuity = deps.nutritionTaskContinuity;
    const binding = continuity?.currentBinding() ?? null;
    const live = continuity?.liveBinding() ?? null;
    return binding !== null
      && live !== null
      && sameNutritionTaskBinding(binding, live)
      && nutritionContinuationPending(deps.toolContext).pending;
  };
  const pendingNutritionStatusMessage = (): string => {
    const summary = nutritionTaskPendingSummary(deps.context.nutrition);
    return `The nutrition review for this recipe is still pending: ${summary}. Nothing was applied or saved. Use Resume Nutrition to continue the pending task.`;
  };
  const pendingNutritionOutcome = (resumeAvailable: boolean): ShisoTurnOutcome => {
    const message = pendingNutritionStatusMessage();
    const next = appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 });
    return {
      ok: true,
      state: next,
      message,
      status: null,
      toolsUsed: Object.freeze([...toolsUsed]) as readonly string[],
      ...(resumeAvailable ? { nutritionTaskResumeAvailable: true } : {}),
    };
  };
  const nutritionAuthorizationRequiredOutcome = (): ShisoTurnOutcome => {
    const resumeAvailable = livePendingNutritionBinding();
    const summary = nutritionTaskPendingSummary(deps.context.nutrition);
    const message = resumeAvailable
      ? `The nutrition review for this recipe is still pending: ${summary}. Nothing was applied or saved. Use Resume Nutrition to continue the pending task.`
      : `I did not run that nutrition capability automatically because this request does not establish an application-owned current-turn nutrition task. Nothing was applied or saved; nothing was changed. Use Start Nutrition Task to run a bounded nutrition task for the active recipe.${summary ? ` Current state: ${summary}.` : ''}`;
    const next = appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 });
    return {
      ok: true,
      state: next,
      message,
      status: null,
      toolsUsed: Object.freeze([...toolsUsed]) as readonly string[],
      ...(resumeAvailable ? { nutritionTaskResumeAvailable: true } : { nutritionTaskStartAvailable: true }),
    };
  };
  const nutritionTaskCancelledOutcome = (): ShisoTurnOutcome => {
    const message = 'The nutrition task was cancelled; nothing was changed or saved.';
    return {
      ok: true,
      state: appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 }),
      message,
      status: null,
      toolsUsed: Object.freeze([...toolsUsed]) as readonly string[],
    };
  };

  /**
   * TKC-NSR-01-F2/F3: an explicit application-owned Resume Nutrition action
   * (existing pending task) or Start Nutrition Task action (bounded task for
   * the active recipe) is the only automatic-completion transaction path
   * without a current explicit nutrition request. Model prose, promise text,
   * task_intent and provider tool requests never reach this function.
   */
  const runAuthorizedNutritionTask = async (
    mode: 'resume' | 'start',
  ): Promise<ShisoTurnOutcome | null> => {
    const continuityPort = deps.nutritionTaskContinuity;
    const activeTaskBinding = continuityPort?.currentBinding() ?? null;
    const liveTaskBinding = continuityPort?.liveBinding() ?? null;
    if (mode === 'resume') {
      if (
        !resumeNutritionRequestAuthorized
        || activeTaskBinding === null
        || liveTaskBinding === null
        || !sameNutritionTaskBinding(activeTaskBinding, liveTaskBinding)
        || !nutritionContinuationPending(deps.toolContext).pending
        || turnRestrictions.readOnly
        || turnRestrictions.prohibitWorkingReviewMutation
        || turnRestrictions.prohibitVaultAccess
      ) {
        return null;
      }
    } else if (
      !startNutritionTaskAuthorized
      || deps.toolContext.recipe === null
      || turnRestrictions.readOnly
      || turnRestrictions.prohibitWorkingReviewMutation
      || turnRestrictions.prohibitVaultAccess
    ) {
      return null;
    }
    // This application-owned transaction may initialize/complete the review
    // through its ports before the first tool call; its own revision/conflict
    // checks and the bounded scope remain authoritative.
    nutritionStateChangedByAuthority = true;
    const followTools: string[] = [];
    const followFindings: ShisoCollectedFinding[] = [];
    const finishFollowThrough = (message: string): ShisoTurnOutcome => {
      let next = working;
      for (const finding of followFindings) next = recordFinding(next, finding);
      const normalized = dedupeNutritionStatusSentences(message);
      next = appendShisoMessage(next, { role: 'assistant', text: normalized, proposalCount: 0 });
      return {
        ok: true,
        state: next,
        message: normalized,
        status: null,
        toolsUsed: Object.freeze([...followTools]) as readonly string[],
      };
    };
    const progress = await tryCulinaryIdentityProgress(deps.toolContext, deps.signal);
    followTools.push(...progress.tools);
    if (deps.signal?.aborted) return cancelled(working, followTools);
    if (progress.investigation?.ok) {
      followFindings.push({ tool: progress.investigation.tool, ok: true, summary: progress.investigation.summary });
    }
    const onlyUserChoices = progress.pending.length > 0
      && progress.pending.every((choice) => choice['kind'] !== 'measurement');
    if (onlyUserChoices) {
      const question = nutritionPendingQuestion(progress.pending);
      return finishFollowThrough(`I examined ${progress.pending.length} unresolved ingredient line(s). ${question ?? 'I still need one or more ingredient choices.'} Nothing was applied or saved.`);
    }
    let completion: ShisoObservation;
    try {
      completion = await executeShisoTool({ tool: 'complete_nutrition' }, deps.toolContext, deps.signal);
    } catch {
      completion = { ok: false, tool: 'complete_nutrition', code: 'unsupported', message: 'Nutrition completion could not be run.' };
    }
    if (
      completion.ok === false
      && (completion.code === 'no_nutrition_review' || completion.code === 'analysis_unavailable')
      && deps.toolContext.runAnalysis !== undefined
    ) {
      try {
        const refreshed = await deps.toolContext.runAnalysis(deps.signal);
        if (refreshed.ok) {
          followTools.push('run_nutrition_analysis');
          completion = await executeShisoTool({ tool: 'complete_nutrition' }, deps.toolContext, deps.signal);
        }
      } catch {
        // Preserve the original bounded failure below.
      }
    }
    if (deps.signal?.aborted) return cancelled(working, followTools);
    followTools.push('complete_nutrition');
    if (!completion.ok) {
      const failureMessage = (completion as Extract<ShisoObservation, { ok: false }>).message;
      followFindings.push({ tool: completion.tool, ok: false, summary: failureMessage });
      return finishFollowThrough(`${failureMessage} No ingredient edits or saves were made.`);
    }
    followFindings.push({ tool: completion.tool, ok: true, summary: completion.summary });
    const data = completion.data;
    const remaining = typeof data['remaining'] === 'number' ? data['remaining'] : 0;
    const notes = Array.isArray(data['notes'])
      ? data['notes'].filter((note): note is string => typeof note === 'string').slice(0, 3)
      : [];
    const remainingRefs = new Set<string>();
    if (Array.isArray(data['remaining_line_refs'])) {
      for (const ref of data['remaining_line_refs']) if (typeof ref === 'string' && ref.length > 0) remainingRefs.add(ref);
    }
    const postCompletionPending = remainingRefs.size > 0
      ? progress.pending.filter((choice) => {
          const ref = choice['line_ref'];
          return typeof ref !== 'string' || remainingRefs.has(ref);
        })
      : remaining === 0
        ? []
        : progress.pending;
    const pendingQuestion = nutritionPendingQuestion(postCompletionPending);
    const requiresAlternativeChoice = (Array.isArray(data['alternative_scenarios'])
      && data['alternative_scenarios'].some((scenario) =>
        scenario !== null && typeof scenario === 'object' && !Array.isArray(scenario)
        && (scenario as Record<string, unknown>)['definitive_choice_required'] === true
      )) || postCompletionPending.length > 0;
    let requiresCookingChoice = false;
    let cookingClarification = '';
    let cookingMessage = '';
    if (!requiresAlternativeChoice) {
      const eligibleCookingTargets = eligibleResolvedCookingTargets(deps.toolContext);
      const cookingTargets = cookingRelevantTargets(deps.toolContext, eligibleCookingTargets);
      if (eligibleCookingTargets.length > 0 && cookingTargets.length > 0) {
        const estimateRefused = /\b(?:do not|don't|dont|without)\b.{0,30}\b(?:estimate|guess)\b/i.test(trimmed);
        const standingEstimateAuthorized =
          deps.nutritionAuthority?.enabled === true
          && !turnRestrictions.restricted
          && !estimateRefused;
        if (requestsCookingRetentionEstimate(trimmed) || standingEstimateAuthorized) {
          const cookingProgress = await applyCookingRetentionEstimate(
            deps.toolContext,
            eligibleCookingTargets,
            turnRestrictions,
            deps.signal,
          );
          followTools.push(...cookingProgress.toolsUsed);
          for (const observation of cookingProgress.observations) {
            if (observation.ok) {
              followFindings.push({ tool: observation.tool, ok: true, summary: observation.summary });
            }
          }
          if (deps.signal?.aborted) return cancelled(working, followTools);
          if (cookingProgress.responded) cookingMessage = cookingProgress.message;
          else {
            requiresCookingChoice = true;
            cookingClarification = cookingClarificationMessage(cookingTargets);
          }
        } else {
          requiresCookingChoice = true;
          cookingClarification = cookingClarificationMessage(cookingTargets);
        }
      }
    }
    const calculatedSummary = completion.summary.replace(/\s*Nothing was applied or saved\.\s*$/i, '').trim();
    let persistenceMessage = requiresAlternativeChoice
      ? `${pendingQuestion ?? 'I still need one or more ingredient choices.'} Nothing was applied or saved.`
      : requiresCookingChoice
        ? cookingClarification
        : 'Calculated only: the prepared contributions remain in the UNSAVED Advanced Nutrition review. Nothing was applied or saved.';
    const saveIntent = classifySaveIntent(trimmed);
    const standingSave = deps.nutritionAuthority?.enabled === true;
    const reviewMutationBlocked = turnRestrictions.readOnly || turnRestrictions.prohibitWorkingReviewMutation;
    const applyBlocked = reviewMutationBlocked || turnRestrictions.prohibitApply || turnRestrictions.prohibitRecipeMutation;
    const saveBlocked = turnRestrictions.readOnly || turnRestrictions.prohibitSave || turnRestrictions.prohibitRecipeMutation || turnRestrictions.prohibitApply;
    if (
      !requiresAlternativeChoice
      && !requiresCookingChoice
      && standingSave
      && saveIntent.reason !== 'save_negated'
      && !applyBlocked
      && !turnRestrictions.restricted
    ) {
      followTools.push('apply_nutrition_review');
      const applied = await executeShisoTool({ tool: 'apply_nutrition_review' }, deps.toolContext, deps.signal);
      const appliedSummary = applied.ok ? applied.summary : (applied as Extract<ShisoObservation, { ok: false }>).message;
      followFindings.push({ tool: applied.tool, ok: applied.ok, summary: appliedSummary });
      if (applied.ok) {
        if (!saveBlocked) {
          followTools.push('save_working_recipe');
          const saved = await executeShisoTool({ tool: 'save_working_recipe' }, deps.toolContext, deps.signal);
          const savedSummary = saved.ok ? saved.summary : (saved as Extract<ShisoObservation, { ok: false }>).message;
          followFindings.push({ tool: saved.tool, ok: saved.ok, summary: savedSummary });
          persistenceMessage = saved.ok && saved.data['saved'] === true
            ? 'Standing nutrition authority applied the reviewed result and the canonical Vault save confirmed persistence.'
            : `The review was applied to the working recipe, but Vault persistence was not confirmed: ${savedSummary}`;
        } else {
          persistenceMessage = 'The reviewed result was applied to the working recipe; Vault save is prohibited by the current instruction. Nothing was saved.';
        }
      } else {
        persistenceMessage = `The application could not apply this review: ${appliedSummary} Nothing was saved.`;
      }
    } else if (reviewMutationBlocked) {
      persistenceMessage = 'Read-only instruction honored: the active nutrition review, recipe, and Vault were not changed; nothing was applied or saved.';
    } else if (applyBlocked || saveBlocked) {
      persistenceMessage = 'The reviewed result remains in the UNSAVED Advanced Nutrition review; applying or saving is prohibited by the current instruction. Nothing was applied or saved.';
    }
    if (deps.signal?.aborted) return cancelled(working, followTools);
    const message = [
      calculatedSummary,
      remaining > 0 ? `${remaining} line(s) still need attention.` : '',
      notes.length > 0 ? `Notes: ${notes.join(' ')}` : '',
      cookingMessage,
      persistenceMessage,
    ].filter((part) => part.length > 0).join(' ');
    return finishFollowThrough(message);
  };
  if (deps.resumeNutritionTask === true) {
    const resumed = await runAuthorizedNutritionTask('resume');
    if (resumed !== null) return resumed;
    const message = 'There is no live pending nutrition task to resume for the active recipe and Vault. Nothing was changed or saved.';
    return {
      ok: true,
      state: appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 }),
      message,
      status: null,
      toolsUsed: Object.freeze([]),
    };
  }
  if (deps.startNutritionTask === true) {
    const started = await runAuthorizedNutritionTask('start');
    if (started !== null) return started;
    const message = 'No active recipe is available for a bounded nutrition task. Nothing was changed or saved.';
    return {
      ok: true,
      state: appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 }),
      message,
      status: null,
      toolsUsed: Object.freeze([]),
    };
  }
  /**
   * ACI-01-F2: every EXECUTED capability, in order, with its real outcome.
   * The cache dedupes requests; the ledger is the authority for what happened.
   * A successful invocation is not automatically a successful mutation: batch
   * items and persistence are recorded separately.
   */
  const attempts: OperationAttempt[] = [];
  const recordAttempt = (args: ShisoToolArgs, observation: ShisoObservation): void => {
    attempts.push(Object.freeze({
      sequence: attempts.length,
      signature: signatureFor(args),
      recipeKey: deps.context.recipeKey,
      tool: args.tool,
      requestedTargets: requestedOperationTargets(args),
      targets: operationTargets(args, observation),
      revision: workingRevision,
      observation,
      items: operationItems(args, observation),
    }));
  };
  const noteRecipeDiscoveryOutcome = (args: ShisoToolArgs, observation: ShisoObservation): void => {
    if (args.tool !== 'discover_recipes' && args.tool !== 'import_recipe' && args.tool !== 'save_working_recipe') return;
    recipeDiscoveryHistory.push(Object.freeze({ args, observation }));
  };
  /** Cached successful reads served without a new tool execution. */
  const cachedRepeatServes = new Map<string, number>();
  /** Bounded Vault recipe facts retained across multi-step tool work. */
  const taskEvidence = createShisoTaskEvidenceStore();
  const EVIDENCE_READ_TOOLS: ReadonlySet<string> = new Set([
    'get_current_recipe',
    'get_nutrition_review',
    'get_branded_evidence',
    'search_usda_foods',
    'inspect_usda_food',
    'investigate_ingredient_amount',
    'investigate_unresolved_ingredients',
    'get_vault_status',
    'get_vault_index',
    'get_vault_recipe',
    'select_vault_recipe',
    'investigate_vault_recipes',
    'inventory_vault_images',
    'get_capability_status',
    'load_usda_catalog',
    'discover_recipes',
  ]);
  const STATE_CHANGING_TOOLS: ReadonlySet<string> = new Set([
    'apply_ingredient_edits',
    'correct_nutrition_ingredient',
    'apply_nutrition_corrections',
    'select_usda_nutrition_source',
    'run_nutrition_analysis',
    'apply_nutrition_review',
    'save_working_recipe',
    'create_recipe_draft',
    'import_recipe',
    'select_vault_recipe',
    'load_usda_catalog',
    'localize_recipe_images',
  ]);
  /**
   * Only genuinely read-only capabilities may be re-served from cache and
   * continue. Anything that can change recipe, review, selection, application,
   * or persistence state is deliberately excluded and keeps the terminal
   * replay-refusal behavior.
   */
  const READ_ONLY_CACHED_CONTINUATION_TOOLS: ReadonlySet<string> = new Set([
    'get_current_recipe',
    'get_nutrition_review',
    'get_branded_evidence',
    'search_usda_foods',
    'inspect_usda_food',
    'investigate_ingredient_amount',
    'investigate_unresolved_ingredients',
    'get_vault_status',
    'get_vault_index',
    'search_vault_recipes',
    'get_vault_recipe',
    'investigate_vault_recipes',
    'get_capability_status',
    'discover_recipes',
  ]);
  /** H-2S: tool signature -> how many times an EQUIVALENT failure occurred. */
  const failureCounts = new Map<string, number>();
  let modelInvocations = 0;
  let toolCalls = 0;
  let researchCalls = 0;
  let executionTurnId: string | undefined;
  let executionAttemptsRemaining: number | undefined;
  let frozenSelectionOptions: NetworkRequestOptions | undefined;
  let observation: ShisoObservation | undefined;
  let turnProvider: { readonly providerId: string; readonly model: string } | undefined;
  let finalizeSent = false;
  /** Set the moment a capability reports a missing prerequisite. */
  let block: ShisoBlock | null = null;
  /** Informational capability availability for the model; the browser still enforces. */
  const rawAvailableTools = availableShisoTools(deps.toolContext);
  const baseAvailableTools = readOnlyRelationshipSelectionBlocked
    ? Object.freeze(rawAvailableTools.filter((tool) => tool !== 'select_vault_recipe'))
    : rawAvailableTools;
  /**
   * CKI-01-F3: internal evidence-gap continuation state. A reply that only
   * announces future work while verified evidence is structurally incomplete is
   * treated as progress, not as the final answer. The requirement is sent only
   * as bounded model-facing continuation metadata and is never included in a
   * user-facing failure report.
   */
  let evidenceRecoveryActive = false;
  /** Actual discovery/import/save observations executed in THIS turn. */
  const recipeDiscoveryHistory: ShisoRecipeDiscoveryWorkflowObservation[] = [];
  let relationshipInvestigationFailed = false;
  const attemptedRecipeReadIds = new Set<string>();
  // Read only the turn-start context snapshot here. Calling the live Vault
  // capability at turn start would mark a pure-chat turn as Vault-dependent and
  // let an unrelated lifecycle transition cancel it. A successful in-turn
  // selection updates this flag below.
  let activeRecipeId = typeof deps.context.recipeKey === 'string' && deps.context.recipeKey.length > 0
    ? deps.context.recipeKey
    : null;
  let activeRecipeAvailable = deps.context.recipe !== null || activeRecipeId !== null;
  const currentAvailableTools = (): readonly ShisoToolName[] => {
    if (!activeRecipeAvailable || baseAvailableTools.includes('get_current_recipe')) return baseAvailableTools;
    return Object.freeze([...baseAvailableTools, 'get_current_recipe']);
  };
  const currentEvidenceGap = () => {
    const tools = currentAvailableTools();
    return pendingShisoTaskEvidenceGap(trimmed, taskEvidence, {
      turnRestrictions,
      vaultInvestigationAvailable: tools.includes('investigate_vault_recipes'),
      recipeReadAvailable: tools.includes('get_vault_recipe'),
      recipePaginationAvailable: tools.includes('get_current_recipe'),
      activeRecipeAvailable,
      activeRecipeId,
      investigationFailed: relationshipInvestigationFailed,
      attemptedRecipeReadIds,
    });
  };
  const noteEvidenceToolOutcome = (args: ShisoToolArgs, outcome: ShisoObservation): void => {
    if (args.tool === 'get_vault_recipe') attemptedRecipeReadIds.add(args.recipe_id);
    if (outcome.ok) return;
    if (args.tool === 'investigate_vault_recipes') relationshipInvestigationFailed = true;
  };

  // ASA-06: natural cooking-retention clarification continuation. A quantity
  // restatement ('2 cups', '2 cups of canola oil') confirms the authored
  // quantity ONLY; it is never interpreted as the retained amount. An explicit
  // estimate authorization ('Use your best estimate', 'Estimate how much oil
  // actually ends up in the fish') continues the pending task through SHISO's
  // disclosed estimate and the application's calculator dry run, without
  // re-reading the recipe or repeating the question.
  const priorAssistant = lastAssistantText(state);
  const cookingRetentionPending = conversationAwaitsCookingRetention(priorAssistant);
  const cookingEstimateRequested = requestsCookingRetentionEstimate(trimmed);
  const quantityRestatement = parseQuantityRestatement(trimmed);
  const explicitCookingEstimateWords = /\b(?:oil|fat|marinade|retain(?:ed|tion)?|absorbed|ends up|frying|dredg(?:ing)?|coating)\b/i.test(trimmed);
  const currentNutrition = deps.toolContext.nutrition as
    | {
        readonly rows?: ReadonlyArray<{ readonly status?: string }>;
        readonly preview?: { readonly unresolved?: ReadonlyArray<unknown> } | null;
      }
    | null
    | undefined;
  const hasOpenNutritionWork = currentNutrition !== null && currentNutrition !== undefined && (
    (currentNutrition.preview?.unresolved?.length ?? 0) > 0 ||
    (Array.isArray(currentNutrition.rows) && currentNutrition.rows.some((row) =>
      row.status === 'needs_amount' || row.status === 'needs_match' || row.status === 'review_suggested'
    ))
  );
  const interceptCookingEstimate = cookingEstimateRequested && (
    cookingRetentionPending || explicitCookingEstimateWords || !hasOpenNutritionWork
  );
  if (
    (cookingRetentionPending || interceptCookingEstimate) &&
    !/\b(?:do not|don't|dont|without)\b.{0,30}\b(?:estimate|guess)\b/i.test(trimmed)
  ) {
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    let cookingContext = deps.toolContext;
    let initTools: string[] = [];
    nutritionStateChangedByAuthority = true;
    if (cookingContext.nutrition === null && cookingContext.recipe !== null) {
      const progress = await tryCulinaryIdentityProgress(cookingContext, deps.signal);
      initTools = [...progress.tools];
      cookingContext = deps.toolContext;
      if (deps.signal?.aborted) return cancelled(working, [...toolsUsed, ...initTools]);
    }
    const eligibleCookingTargets = eligibleResolvedCookingTargets(cookingContext);
    const allCookingTargets = cookingRelevantTargets(cookingContext, eligibleCookingTargets);
    if (quantityRestatement !== null && !cookingEstimateRequested) {
      if (allCookingTargets.length > 0) {
        const message = cookingClarificationMessage(allCookingTargets);
        let next = appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 });
        next = recordFinding(next, {
          tool: 'get_nutrition_review',
          ok: true,
          summary: 'Authored quantity confirmed; cooking retention still needs an estimate or measurement.',
        });
        return {
          ok: true,
          state: next,
          message,
          status: null,
          toolsUsed: Object.freeze([...initTools]) as readonly string[],
        };
      }
    } else if (cookingEstimateRequested) {
      const cookingEstimateRelevant = allCookingTargets.length > 0 || explicitCookingEstimateWords;
      if (!cookingEstimateRelevant || eligibleCookingTargets.length === 0) {
        if (cookingRetentionPending) {
          const message = 'No resolved cooking-retention line is available to estimate. Complete the ingredient review first; nothing was applied or saved.';
          const next = appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 });
          return { ok: true, state: next, message, status: null, toolsUsed: Object.freeze([...initTools]) as readonly string[] };
        }
        // Otherwise fall through to the existing nutrition-completion shortcut.
      } else {
        const progress = await applyCookingRetentionEstimate(cookingContext, eligibleCookingTargets, turnRestrictions, deps.signal);
        if (deps.signal?.aborted) return cancelled(working, [...toolsUsed, ...initTools, ...progress.toolsUsed]);
        if (progress.responded) {
          let next = working;
          for (const observation of progress.observations) {
            if (!observation.ok) continue;
            next = recordFinding(next, { tool: observation.tool, ok: true, summary: observation.summary });
          }
          let message = progress.message;
          let usedTools = [...initTools, ...progress.toolsUsed];
          const saveIntent = classifySaveIntent(trimmed);
          const explicitSave = saveIntent.authorized;
          const explicitApply = requestsAffirmativeNutritionApply(trimmed);
          const standingSave = deps.nutritionAuthority?.enabled === true;
          const reviewMutationBlocked = turnRestrictions.readOnly || turnRestrictions.prohibitWorkingReviewMutation;
          const applyBlocked = reviewMutationBlocked || turnRestrictions.prohibitApply || turnRestrictions.prohibitRecipeMutation;
          const saveBlocked = turnRestrictions.readOnly || turnRestrictions.prohibitSave || turnRestrictions.prohibitRecipeMutation || turnRestrictions.prohibitApply;
          const explicitApplyAllowed = progress.applied && explicitApply && !applyBlocked;
          const autoStandingAllowed = progress.applied
            && standingSave
            && !turnRestrictions.restricted
            && saveIntent.reason !== 'save_negated';
          const explicitSaveAllowed = progress.applied
            && explicitSave
            && !turnRestrictions.restricted
            && saveIntent.reason !== 'save_negated';
          const mayApply = explicitApplyAllowed || autoStandingAllowed || explicitSaveAllowed;
          const maySave = mayApply
            && (explicitSave || standingSave)
            && !saveBlocked
            && saveIntent.reason !== 'save_negated';
          if (mayApply) {
            message = message.replace(/The working review was recalculated; nothing was applied(?: to the recipe)? or saved yet\.?/i, '').trim();
            const applied = await executeShisoTool({ tool: 'apply_nutrition_review' }, cookingContext, deps.signal);
            usedTools.push('apply_nutrition_review');
            for (const observation of [applied]) {
              if (observation.ok) next = recordFinding(next, { tool: observation.tool, ok: true, summary: observation.summary });
            }
            if (applied.ok) {
              if (maySave) {
                const saved = await executeShisoTool({ tool: 'save_working_recipe' }, cookingContext, deps.signal);
                usedTools.push('save_working_recipe');
                if (saved.ok) next = recordFinding(next, { tool: saved.tool, ok: true, summary: saved.summary });
                message = saved.ok && saved.data['saved'] === true
                  ? `${message} ${standingSave ? 'Standing nutrition authority applied' : 'The explicit save applied'} the reviewed result and the canonical Vault save confirmed persistence.`.replace(/\s+/g, ' ').trim()
                  : `${message} The review was applied to the working recipe, but Vault persistence was not confirmed: ${saved.ok ? saved.summary : (saved as Extract<ShisoObservation, { ok: false }>).message}`.replace(/\s+/g, ' ').trim();
              } else {
                message = `${message} The reviewed cooking adjustment was applied to the working recipe (unsaved); nothing was saved.`.replace(/\s+/g, ' ').trim();
              }
            } else {
              message = `${message} The application could not apply this review: ${(applied as Extract<ShisoObservation, { ok: false }>).message} Nothing was saved.`.replace(/\s+/g, ' ').trim();
            }
          }
          next = appendShisoMessage(next, { role: 'assistant', text: message, proposalCount: 0 });
          return {
            ok: true,
            state: next,
            message,
            status: null,
            toolsUsed: Object.freeze(usedTools) as readonly string[],
          };
        }
      }
    }
  }

  // A direct answer to the consolidated culinary question is a deterministic
  // continuation, not a new open-ended chat turn. Process the supported
  // selections through the SAME authenticated review first, then report the
  // specific blockers. This keeps the verified review intact even when the
  // model would otherwise spend its turn re-reading it.
  if (!classifySaveIntent(trimmed).authorized && !requestsAffirmativeNutritionApply(trimmed) && conversationAwaitsNutritionChoices(state)) {
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    const continuation = await tryCulinaryChoiceContinuation(
      withScopedNutritionAuthority(['read', 'source']),
      trimmed,
      deps.signal,
    );
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    if (continuation !== null) {
      let next = working;
      for (const observation of continuation.observations) {
        if (!observation.ok) continue;
        next = recordFinding(next, {
          tool: observation.tool,
          ok: true,
          summary: observation.summary,
        });
      }
      next = appendShisoMessage(next, {
        role: 'assistant',
        text: continuation.message,
        proposalCount: 0,
      });
      return {
        ok: true,
        state: next,
        message: continuation.message,
        status: null,
        toolsUsed: Object.freeze([...continuation.toolsUsed]) as readonly string[],
      };
    }
  }

  // A Vault count is a deterministic read of the active application snapshot.
  // It does not need a provider call and therefore cannot be confused with a
  // stale screen count or a provider entitlement failure.
  if (requestsVaultCount(trimmed) && deps.toolContext.vault !== undefined) {
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    const result = await Promise.resolve(executeShisoTool({ tool: 'get_vault_status' }, deps.toolContext, deps.signal));
    if (!result.ok) {
      const failure = result as Extract<ShisoObservation, { ok: false }>;
      return { ok: false, state: working, message: null, status: failure.message, toolsUsed };
    }
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    const count = typeof result.data['recipe_count'] === 'number' ? result.data['recipe_count'] : 0;
    const next = recordFinding(appendShisoMessage(working, {
      role: 'assistant',
      text: `Your active Vault contains ${count} recipe${count === 1 ? '' : 's'}.`,
      proposalCount: 0,
    }), { tool: result.tool, ok: true, summary: result.summary });
    return { ok: true, state: next, message: next.messages[next.messages.length - 1]?.text ?? null, status: null, toolsUsed: ['get_vault_status'] };
  }

  // These phrases authorize preparing a nutrition estimate in the existing
  // unsaved Advanced Nutrition review. Route deterministically so they cannot
  // be misread as a recipe-edit command or spend an unnecessary chat turn.
  // This shortcut is only valid when the application already owns an open
  // review. From general SHISO chat, the same language must remain available to
  // the capability workflow so SHISO can select the Vault recipe, load USDA,
  // and initialize the review instead of failing with "no nutrition review".
  if (
    requestsEstimatedNutrition(trimmed) &&
    deps.context.draft === undefined &&
    (
      deps.toolContext.nutrition !== null ||
      // An explicit completion request for the active recipe may initialize the
      // same application-owned review. It still cannot select a different
      // recipe or bypass the existing prerequisites.
      (deps.toolContext.recipe !== null && deps.toolContext.runAnalysis !== undefined)
    ) &&
    // Explicit authored-text preservation is a hard user instruction. Let the
    // normal (guarded) tool path handle any model correction request so it can
    // be refused and reported, rather than silently bypassing the request.
    !/\b(?:leave|keep)\b.{0,60}\b(?:ingredients?|recipe)\b.{0,30}\b(?:unchanged|as written|as is|intact|same)\b/i.test(trimmed)
  ) {
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    nutritionStateChangedByAuthority = true;
    // Completion must first promote every deterministic select_source action
    // the authenticated review already supports. Relying on the exact wording
    // "remaining/unresolved" skipped this pass and left direct-mass/source-ready
    // lines to an AI estimate (or to nothing) despite valid USDA evidence.
    const culinaryProgress = await tryCulinaryIdentityProgress(deps.toolContext, deps.signal);
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    // If the only open blockers are genuine authored choices (equal alternatives
    // or a composition), no estimation pass can decide them. Ask the one
    // consolidated question instead of spending a completion pass and then
    // asking the same question anyway.
    const onlyUserChoices = culinaryProgress.pending.length > 0
      && culinaryProgress.pending.every((choice) => choice['kind'] !== 'measurement');
    if (onlyUserChoices) {
      const investigation = culinaryProgress.investigation;
      const data = investigation?.ok ? investigation.data : {};
      const examined = typeof data['examined'] === 'number' ? data['examined'] : culinaryProgress.pending.length;
      const selectedProgress = culinaryProgress.selectedSources.length > 0
        ? ` Selected ${culinaryProgress.selectedSources.length} authenticated source(s): ${culinaryProgress.selectedSources.slice(0, 6).join('; ')}${culinaryProgress.selectedSources.length > 6 ? `; and ${culinaryProgress.selectedSources.length - 6} more` : ''}.`
        : '';
      const question = nutritionPendingQuestion(culinaryProgress.pending);
      const message = `I examined ${examined} unresolved ingredient line(s).${selectedProgress} ${question ?? 'I still need one or more ingredient choices.'} Nothing was applied or saved.`;
      let next = appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 });
      if (investigation?.ok) next = recordFinding(next, { tool: investigation.tool, ok: true, summary: investigation.summary });
      return { ok: true, state: next, message, status: null, toolsUsed: Object.freeze([...culinaryProgress.tools]) as readonly string[] };
    }
    let result: ShisoObservation;
    try {
      result = await executeShisoTool({ tool: 'complete_nutrition' }, deps.toolContext, deps.signal);
    } catch {
      result = { ok: false, tool: 'complete_nutrition', code: 'unsupported', message: 'Nutrition completion could not be run.' };
    }
    // A published review context can exist while its active analysis owner is
    // not yet able to accept the prepared contributions (the mounted card can
    // still be publishing its review under parallel load). Retry only on an
    // ownership failure, after refreshing through the real owner; a real
    // calculation/rejection result is never retried.
    let ownerRefreshUsed = false;
    if (
      result.ok === false &&
      (result.code === 'no_nutrition_review' || result.code === 'analysis_unavailable') &&
      deps.toolContext.runAnalysis !== undefined
    ) {
      try {
        const refreshed = await deps.toolContext.runAnalysis(deps.signal);
        if (refreshed.ok) {
          ownerRefreshUsed = true;
          result = await executeShisoTool({ tool: 'complete_nutrition' }, deps.toolContext, deps.signal);
        }
      } catch {
        // Preserve the original bounded failure.
      }
    }
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    const summary = result.ok ? result.summary : (result as { readonly message: string }).message;
    const data = result.ok ? result.data : {};
    const breakdown = data['breakdown'] !== null && typeof data['breakdown'] === 'object' && !Array.isArray(data['breakdown'])
      ? data['breakdown'] as Record<string, unknown>
      : {};
    const count = (key: string): number => typeof breakdown[key] === 'number' ? breakdown[key] as number : 0;
    const total = typeof data['total_lines'] === 'number' ? data['total_lines'] : 0;
    const accounted = typeof data['accounted'] === 'number' ? data['accounted'] : 0;
    const remaining = typeof data['remaining'] === 'number' ? data['remaining'] : 0;
    const initialUnresolved = typeof data['initial_unresolved'] === 'number' ? data['initial_unresolved'] : 0;
    const resolvedNew = typeof data['resolved_new'] === 'number' ? data['resolved_new'] : 0;
    const partialKnown = count('partial_known');
    const notes = Array.isArray(data['notes'])
      ? data['notes'].filter((note): note is string => typeof note === 'string').slice(0, 3)
      : [];
    const alternativeSummary = Array.isArray(data['alternative_scenarios'])
      ? data['alternative_scenarios'].slice(0, 3).flatMap((scenario) => {
          if (scenario === null || typeof scenario !== 'object' || Array.isArray(scenario)) return [];
          const branches = (scenario as Record<string, unknown>)['branches'];
          if (!Array.isArray(branches)) return [];
          const labels = branches.slice(0, 4).flatMap((branch) => {
            if (branch === null || typeof branch !== 'object' || Array.isArray(branch)) return [];
            const value = branch as Record<string, unknown>;
            if (typeof value['name'] !== 'string') return [];
            const grams = typeof value['resolved_grams'] === 'number' ? `, ${value['resolved_grams']} g` : ', unresolved';
            const fdc = typeof value['fdc_id'] === 'number' ? `, FDC ${value['fdc_id']}` : '';
            return [`${value['name']}${fdc}${grams}`];
          });
          return labels.length > 0 ? [`Alternative scenarios (not combined): ${labels.join(' versus ')}.`] : [];
        }).join(' ')
      : '';
    const steps = Array.isArray(data['steps']) ? data['steps'] : [];
    const aiStep = steps.find((step) => step !== null && typeof step === 'object' && !Array.isArray(step) && (step as Record<string, unknown>)['stage'] === 'ai_estimate') as Record<string, unknown> | undefined;
    const aiFailed = aiStep?.['attempted'] === true && (aiStep?.['selected'] ?? 0) === 0;
    const aiFailureNote = notes.find((note) => /AI|provider|estimate/i.test(note));
    const sourceBreakdown = [
      `${count('generic_usda')} generic USDA`,
      `${count('usda_branded')} USDA Branded`,
      `${count('external_research')} external research`,
      `${count('ai_estimated')} AI-estimated`,
    ].join(', ');
    const nutrientCoverage = data['nutrient_coverage'];
    const isNutrientGapPass =
      nutrientCoverage !== null &&
      typeof nutrientCoverage === 'object' &&
      !Array.isArray(nutrientCoverage) &&
      typeof (nutrientCoverage as Record<string, unknown>)['gap_lines_examined'] === 'number';
    const remainingRefs = new Set<string>();
    if (Array.isArray(data['remaining_line_refs'])) {
      for (const ref of data['remaining_line_refs']) {
        if (typeof ref === 'string' && ref.length > 0) remainingRefs.add(ref);
      }
    }
    if (Array.isArray(data['remaining_lines'])) {
      for (const line of data['remaining_lines']) {
        if (line !== null && typeof line === 'object' && !Array.isArray(line) && typeof (line as Record<string, unknown>)['line_ref'] === 'string') {
          remainingRefs.add((line as Record<string, unknown>)['line_ref'] as string);
        }
      }
    }
    // Completion decisions come from the CURRENT post-completion review. A
    // measurement question captured before complete_nutrition ran must not
    // survive a validated AI estimate, and it must not block Apply/Save.
    const postCompletionPending = result.ok
      ? (remainingRefs.size > 0
          ? culinaryProgress.pending.filter((choice) => {
              const ref = choice['line_ref'];
              return typeof ref !== 'string' || remainingRefs.has(ref);
            })
          : remaining === 0
            ? []
            : culinaryProgress.pending)
      : culinaryProgress.pending;
    const pendingQuestion = nutritionPendingQuestion(postCompletionPending);
    const requiresAlternativeChoice = (Array.isArray(data['alternative_scenarios']) &&
      data['alternative_scenarios'].some((scenario) =>
        scenario !== null && typeof scenario === 'object' && !Array.isArray(scenario) &&
        (scenario as Record<string, unknown>)['definitive_choice_required'] === true
      )) || postCompletionPending.length > 0;
    // ASA-06: after the identity/mass pass, classify cooking-retention lines.
    // A material retention question is asked ONCE unless the owner already
    // authorized an estimate in this message. A quantity restatement never
    // becomes the retained amount.
    const eligibleCookingTargets = result.ok && !requiresAlternativeChoice
      ? eligibleResolvedCookingTargets(deps.toolContext)
      : [];
    const cookingTargets = result.ok && !requiresAlternativeChoice
      ? cookingRelevantTargets(deps.toolContext, eligibleCookingTargets)
      : [];
    let requiresCookingChoice = false;
    let cookingClarificationText = '';
    let cookingEstimateMessage = '';
    let cookingProgress: CookingRetentionProgress | null = null;
    if (result.ok && !requiresAlternativeChoice && cookingTargets.length > 0) {
      const estimateRefused = /\b(?:do not|don't|dont|without)\b.{0,30}\b(?:estimate|guess)\b/i.test(trimmed);
      // NSR-01: under the owner's standing Vault nutrition authorization, use
      // the existing disclosed culinary-estimate capability rather than stalling
      // every cooking-medium line for repetitive per-ingredient approval.
      const standingEstimateAuthorized =
        deps.nutritionAuthority?.enabled === true &&
        !turnRestrictions.restricted &&
        !estimateRefused;
      if (requestsCookingRetentionEstimate(trimmed) || standingEstimateAuthorized) {
        cookingProgress = await applyCookingRetentionEstimate(deps.toolContext, eligibleCookingTargets, turnRestrictions, deps.signal);
        if (cookingProgress.responded) {
          cookingEstimateMessage = cookingProgress.message;
        } else {
          requiresCookingChoice = true;
          cookingClarificationText = cookingClarificationMessage(cookingTargets);
        }
      } else {
        requiresCookingChoice = true;
        cookingClarificationText = cookingClarificationMessage(cookingTargets);
      }
    }
    // `complete_nutrition` is deliberately honest about its own unsaved stage,
    // but that sentence must not survive into a final response after a later
    // Apply/Save transaction succeeds. The transaction outcome below is the
    // sole persistence claim in the delivered message.
    const calculatedSummary = summary.replace(/\s*Nothing was applied or saved\.\s*$/i, '').trim();
    const selectedProgress = culinaryProgress.selectedSources.length > 0
      ? `I selected ${culinaryProgress.selectedSources.slice(0, 4).join('; ')}${culinaryProgress.selectedSources.length > 4 ? `; and ${culinaryProgress.selectedSources.length - 4} more` : ''} before completing the review. `
      : culinaryProgress.selected > 0
        ? `I selected ${culinaryProgress.selected} authenticated source${culinaryProgress.selected === 1 ? '' : 's'} before completing the review. `
        : '';
    let persistenceMessage = requiresAlternativeChoice
      ? `${selectedProgress}${pendingQuestion ?? 'I still need one or more ingredient choices.'} Nothing was applied or saved.`
      : requiresCookingChoice
        ? `${selectedProgress}${cookingClarificationText}`
        : (turnRestrictions.readOnly || turnRestrictions.prohibitWorkingReviewMutation)
          ? 'Read-only instruction honored: the active nutrition review, recipe, and Vault were not changed; nothing was applied or saved.'
          : culinaryProgress.selected > 0
            ? `${selectedProgress}The prepared contributions remain in the UNSAVED Advanced Nutrition review. Nothing was applied or saved.`
            : 'Calculated only: the prepared contributions remain in the UNSAVED Advanced Nutrition review. Nothing was applied or saved.';
    const shortcutTools = [
      ...culinaryProgress.tools,
      ...(ownerRefreshUsed && !culinaryProgress.tools.includes('run_nutrition_analysis')
        ? ['run_nutrition_analysis']
        : []),
      ...(cookingProgress !== null ? [...cookingProgress.toolsUsed] : []),
      'complete_nutrition',
    ];
    let shortcutState = working;
    if (cookingProgress !== null) {
      for (const observation of cookingProgress.observations) {
        if (!observation.ok) continue;
        shortcutState = recordFinding(shortcutState, {
          tool: observation.tool,
          ok: true,
          summary: observation.summary,
        });
      }
    }
    const cookingBatchFailed = cookingProgress !== null && cookingProgress.ok !== true;
    const saveIntent = classifySaveIntent(trimmed);
    const explicitSave = saveIntent.authorized;
    const standingSave = deps.nutritionAuthority?.enabled === true;
    if (
      !requiresAlternativeChoice &&
      !requiresCookingChoice &&
      !cookingBatchFailed &&
      result.ok &&
      (explicitSave || standingSave) &&
      saveIntent.reason !== 'save_negated' &&
      !turnRestrictions.restricted
    ) {
      shortcutTools.push('apply_nutrition_review');
      const applied = await executeShisoTool({ tool: 'apply_nutrition_review' }, deps.toolContext, deps.signal);
      const appliedSummary = applied.ok ? applied.summary : (applied as Extract<ShisoObservation, { ok: false }>).message;
      shortcutState = recordFinding(shortcutState, {
        tool: applied.tool,
        ok: applied.ok,
        summary: appliedSummary,
      });
      if (applied.ok) {
        shortcutTools.push('save_working_recipe');
        const saved = await executeShisoTool({ tool: 'save_working_recipe' }, deps.toolContext, deps.signal);
        const savedSummary = saved.ok ? saved.summary : (saved as Extract<ShisoObservation, { ok: false }>).message;
        shortcutState = recordFinding(shortcutState, {
          tool: saved.tool,
          ok: saved.ok,
          summary: savedSummary,
        });
        persistenceMessage = saved.ok && saved.data['saved'] === true
          ? `${standingSave ? 'Standing nutrition authority' : 'The explicit save'} applied the reviewed result and the canonical Vault save confirmed persistence.`
          : `The review was applied to the working recipe, but Vault persistence was not confirmed: ${savedSummary}`;
      } else {
        persistenceMessage = `The application could not apply this review: ${appliedSummary} Nothing was saved.`;
      }
    }
    const message = result.ok
      ? isNutrientGapPass
        ? `${calculatedSummary}${notes.length > 0 ? ` Notes: ${notes.join(' ')}` : ''}${alternativeSummary.length > 0 ? ` ${alternativeSummary}` : ''}${cookingEstimateMessage ? ` ${cookingEstimateMessage}` : ''} ${persistenceMessage}`
        : `I completed a bounded source-first pass: ${resolvedNew} of ${initialUnresolved} previously unresolved line(s) resolved; ` +
          `${accounted} of ${total} ingredient lines covered (${sourceBreakdown}). ` +
          `${remaining > 0 ? `${remaining} still need attention. ` : 'Every ingredient line is accounted for. '}` +
          `${partialKnown > 0 ? `${partialKnown} line(s) retain unknown nutrients. ` : ''}` +
          `${aiFailed && aiFailureNote ? `No AI nutrition estimate was confirmed. ${aiFailureNote} ` : ''}` +
          `${notes.length > 0 && !aiFailed ? `Source notes: ${notes.join(' ')} ` : ''}` +
          `${alternativeSummary.length > 0 ? `${alternativeSummary} ` : ''}` +
          `${cookingEstimateMessage ? `${cookingEstimateMessage} ` : ''}` +
          persistenceMessage
      : `${summary} No ingredient edits or saves were made.`;
    const normalizedMessage = dedupeNutritionStatusSentences(message);
    const nextState = result.ok
      ? recordFinding(appendShisoMessage(shortcutState, { role: 'assistant', text: normalizedMessage, proposalCount: 0 }), { tool: result.tool, ok: true, summary: result.summary })
      : appendShisoMessage(shortcutState, { role: 'assistant', text: normalizedMessage, proposalCount: 0 });
    return {
      ok: true,
      state: nextState,
      message: normalizedMessage,
      status: null,
      toolsUsed: Object.freeze(shortcutTools) as readonly string[],
    };
  }

  // Compatibility fallback for isolated surfaces that do not expose the new
  // authenticated selection port. The full App surface takes the normal model
  // path and can execute select_usda_nutrition_source; a surface without that
  // owner must still explain the existing manual control honestly.
  if (requestsManualUsdaChoice(trimmed) && deps.toolContext.applyNutritionSourceSelection === undefined) {
    const message = deps.toolContext.nutrition === null
      ? 'Open Advanced Nutrition for this recipe, then choose the intended USDA record from that ingredient row. The nutrition owner is not mounted here. Nothing was changed or saved.'
      : 'This nutrition surface does not expose the authenticated source-selection owner yet. Use the “Use this match” control in Advanced Nutrition. Nothing was changed or saved.';
    return {
      ok: true,
      state: appendShisoMessage(working, { role: 'assistant', text: message, proposalCount: 0 }),
      message,
      status: null,
      toolsUsed: [],
    };
  }

  /**
   * H-2S — DETERMINISTIC SIMPLE EDITS RUN BEFORE THE MODEL.
   *
   * A single unmistakable edit command ("Change the 2 jalapeños to 3 jalapeños.
   * Do not save.") is planned and executed entirely in the application: zero
   * provider calls, one edit through the existing authority, one concise reply.
   * Anything unclear falls through to the normal conversation below.
   */
  const deterministic = await tryDeterministicEdit(deps.toolContext, trimmed);
  // The owner may have completed an already-started edit while this turn was
  // being cancelled. Preserve that underlying change, but never publish it as
  // the active turn's successful result after cancellation was observed.
  if (deps.signal?.aborted) return cancelled(working, toolsUsed);
  if (deterministic !== null) {
    const assistantMessage: ShisoConversationMessage = {
      role: 'assistant',
      text: deterministic.message,
      proposalCount: 0,
    };
    const nextState: ShisoConversationState = recordFinding(
      appendShisoMessage(working, assistantMessage),
      { tool: 'apply_ingredient_edits', ok: true, summary: deterministic.summary },
    );
    return {
      ok: true,
      state: nextState,
      message: deterministic.message,
      status: null,
      toolsUsed: Object.freeze(['apply_ingredient_edits']) as readonly string[],
    };
  }

  const retain = (next: ShisoObservation): void => {
    const summary = observationSummary(next);
    collected.push({ tool: next.tool, ok: next.ok, summary });
    working = recordFinding(working, { tool: next.tool, ok: next.ok, summary });
  };

  const executeRecipeDiscoveryWorkflowTool = async (args: ShisoToolArgs): Promise<ShisoObservation> => {
    if (args.tool === 'discover_recipes') {
      researchCalls += 1;
      toolCalls += 1;
    } else {
      toolCalls += 1;
    }
    let result: ShisoObservation;
    try {
      result = await executeShisoTool(args, deps.toolContext, deps.signal, trimmed);
    } catch {
      result = {
        ok: false,
        tool: args.tool,
        code: 'unsupported',
        message: 'That capability could not be completed.',
      } as ShisoObservation;
    }
    if (deps.signal?.aborted) return result;
    const cacheKey = cacheKeyFor(args);
    cache.set(cacheKey, result);
    recordAttempt(args, result);
    if (result.ok && STATE_CHANGING_TOOLS.has(args.tool)) {
      workingRevision += 1;
      for (const [key, value] of cache) {
        if (key !== cacheKey && EVIDENCE_READ_TOOLS.has(value.tool)) cache.delete(key);
      }
      cachedRepeatServes.clear();
    }
    noteEvidenceToolOutcome(args, result);
    noteRecipeDiscoveryOutcome(args, result);
    if (result.ok) {
      captureShisoTaskEvidence(taskEvidence, result);
      retain(result);
      observation = result;
    } else {
      retain(result);
      if (observation === undefined || !observation.ok) observation = result;
    }
    toolsUsed.push(args.tool);
    deps.onProgress?.({ kind: 'tool', step: toolCalls, tool: args.tool, ok: result.ok });
    return result;
  };

  const completeRecipeDiscoveryWorkflow = async (
    options: { readonly modelQueryHint?: unknown } = {},
  ): Promise<ShisoTurnOutcome | null> => {
    if (activeRecipeDiscoveryObjective === null) return null;
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    const workflow = await runShisoRecipeDiscoveryWorkflow({
      objective: activeRecipeDiscoveryObjective,
      restrictions: turnRestrictions,
      availableTools: currentAvailableTools(),
      capabilityAvailable: (tool) => {
        if (tool === 'save_working_recipe') {
          return deps.toolContext.recipe !== null && deps.toolContext.saveWorkingRecipe !== undefined;
        }
        if (tool === 'import_recipe') return deps.toolContext.importRecipe !== undefined;
        if (tool === 'discover_recipes') return deps.toolContext.discoverRecipes !== undefined;
        return false;
      },
      ...(deps.recipeDiscoveryResume !== undefined ? { resume: deps.recipeDiscoveryResume } : {}),
      history: recipeDiscoveryHistory,
      execute: executeRecipeDiscoveryWorkflowTool,
      ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
      ...(options.modelQueryHint !== undefined ? { modelQueryHint: options.modelQueryHint } : {}),
      workingRecipeAvailable: () => deps.toolContext.recipe !== null,
    });
    if (deps.signal?.aborted || workflow.cancelled === true) return cancelled(working, toolsUsed);
    const next = appendShisoMessage(working, {
      role: 'assistant',
      text: workflow.message,
      proposalCount: 0,
    });
    return {
      ok: true,
      state: next,
      message: workflow.message,
      status: null,
      toolsUsed: Object.freeze([...toolsUsed]) as readonly string[],
      recipeDiscoveryWorkflow: workflow,
    };
  };

  // A plain-language branch choice is already a trusted current-user decision.
  // Execute the authenticated source-selection capability before asking the
  // model for its next step, so the model cannot burn the turn rediscovering a
  // record/portion that the application can safely promote itself.
  const deterministicSelection = await tryDeterministicNutritionSourceSelection(
    withScopedNutritionAuthority(['read', 'source']),
    trimmed,
    deps.signal,
  );
  if (deterministicSelection !== null) {
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    observation = deterministicSelection;
    toolsUsed.push(deterministicSelection.tool);
    toolCalls = 1;
    recordAttempt({ tool: deterministicSelection.tool } as ShisoToolArgs, deterministicSelection);
    if (deterministicSelection.ok) {
      workingRevision += 1;
      nutritionStateChangedByAuthority = true;
      retain(deterministicSelection);
    }
    deps.onProgress?.({
      kind: 'tool',
      step: toolCalls,
      tool: deterministicSelection.tool,
      ok: deterministicSelection.ok,
    });
  }

  /**
   * H-2S — REPEATED EQUIVALENT FAILURES ARE TERMINAL.
   *
   * The human test showed the model repeating the same empty-argument edit
   * attempt until the budget died: two reads, two identical failures, no
   * result. A second identical failure now ends the turn immediately with a
   * truthful, actionable account instead of burning the remaining budget.
   */
  const noteFailure = (tool: string, signature: string, next: ShisoObservation): ShisoTurnOutcome | null => {
    if (next.ok) return null;
    const count = (failureCounts.get(signature) ?? 0) + 1;
    failureCounts.set(signature, count);
    if (count < 2) return null;
    const editing = EDITING_TOOLS.has(tool);
    return {
      ok: true,
      state: working,
      message: editing
        ? 'I stopped instead of repeating the same failing step, so nothing was changed.\n\n' +
          'If you meant to change an ingredient, tell me the exact change in one line — for example: ' +
          '"change 2 cups of flour to 3 cups".'
        : `I stopped instead of repeating the same failing ${humanShisoToolLabel(tool)} step. ` +
          'No verified result was produced and nothing was changed. Try a narrower request or a different source, and I will take a different approach.',
      status: null,
      toolsUsed,
    };
  };

  /**
   * Recognises the "prerequisite missing" family and records the block ONCE.
   *
   * A failure is not a finding. Before H-1F it was retained as one, so the final
   * report listed the same unavailable capability three times as though those
   * were three separate results.
   */
  const detectBlock = (next: ShisoObservation): void => {
    if (next.ok || block !== null) return;
    const code = (next as { code?: unknown }).code;
    const message = String((next as { message?: unknown }).message ?? '');
    const bundleMissing = /catalogue is not loaded|USDA catalogue is not loaded/i.test(message);
    if (
      code === 'no_nutrition_review' ||
      code === 'no_analysis_owner' ||
      code === 'review_not_initialized'
    ) {
      block = {
        reason: bundleMissing
          ? 'the USDA food catalogue has not been loaded in this browser yet, so no food lookup or nutrition calculation can run.'
          : 'this recipe has no initialized Advanced Nutrition review yet, so there is nothing to analyse or review.',
        recovery: bundleMissing
          ? 'open Advanced Nutrition for this recipe and choose "Load USDA data" — the catalogue is never loaded automatically — then ask me again.'
          : 'open Advanced Nutrition for this recipe so its review is initialized, then ask me again.',
        blocked: Object.freeze([...USDA_DEPENDENT_TOOLS] as ShisoToolName[]),
      };
    }
  };

  /**
   * Editing capabilities whose SUCCESS changes the working recipe or review.
   * Used ONLY to keep the deterministic fallback honest: if one of these ran
   * and nothing succeeded, the report must say so instead of letting a read-back
   * (for example get_current_recipe) imply an edit happened.
   */
  const EDITING_TOOLS: ReadonlySet<string> = new Set([
    'apply_ingredient_edits',
    'correct_nutrition_ingredient',
    'apply_nutrition_corrections',
    'select_usda_nutrition_source',
    'apply_nutrition_review',
    'save_working_recipe',
    'create_recipe_draft',
    'import_recipe',
    'localize_recipe_images',
  ]);
  /**
   * Deterministic delivery of everything already known, with NO provider call.
   *
   * This is the H-1F answer to "provider timeout, so the user got nothing":
   * when the model cannot answer, the application still renders the findings it
   * already verified.
   *
   * H-2R: it also states plainly when NO edit succeeded. A recovered transcript
   * must never read as though retrieving recipe information had changed it.
   */
  const deterministicReport = (lead: string): string => {
    const body =
      collected.length === 0
        ? 'I did not gather any results before this stopped.'
        : collected.map((f, i) => `${i + 1}. **${humanShisoToolLabel(f.tool)}** — ${f.summary}`).join('\n');
    const facts = renderShisoUserTaskEvidence(taskEvidence);
    const factsBlock = facts.length > 0
      ? `\n\n**What SHISO already verified:**\n${facts}`
      : '';
    const editAttempted = toolsUsed.some((tool) => EDITING_TOOLS.has(tool));
    const editSucceeded = collected.some((f) => f.ok && EDITING_TOOLS.has(f.tool));
    const saveConfirmed = attempts.some((entry) =>
      entry.observation.ok
      && entry.observation.data['saved'] === true
      && (entry.tool === 'save_working_recipe' || entry.tool === 'create_recipe_draft'));
    const applyConfirmed = attempts.some((entry) =>
      entry.observation.ok && entry.tool === 'apply_nutrition_review' && entry.observation.data['applied'] === true);
    const workingReviewTools = new Set([
      'select_usda_nutrition_source',
      'apply_nutrition_corrections',
      'correct_nutrition_ingredient',
      'apply_nutrition_review',
      'set_cooking_adjustment',
    ]);
    const workingReviewChanged = collected.some((f) => f.ok && workingReviewTools.has(f.tool));
    const changeNote = saveConfirmed
      ? '\n\nA Vault save was confirmed for the successful changes.'
      : applyConfirmed
        ? '\n\nChanges were applied to the unsaved working recipe, but no Vault save was confirmed.'
        : workingReviewChanged
          ? '\n\nChanges are present in the unsaved working nutrition review; nothing was applied to the recipe or saved to the Vault.'
          : editAttempted && !editSucceeded
            ? '\n\n**No recipe change was applied in this message.** No edit or save succeeded, so your working copy is exactly as it was.'
            : '';
    const recoveryNote = /\b(?:try again|retry|choose another|select another|re-?analyse|refresh|wait)\b/i.test(`${lead} ${body}`)
      ? ''
      : '\n\nYou can retry this request when ready.';
    return `${lead}\n\n${body}${factsBlock}${changeNote}${recoveryNote}`;
  };

  /**
   * F4 — the model's final prose is never authoritative for an operation that
   * had a failed tool observation.  Keep the failed observations alongside the
   * successful findings and render a bounded, operation-specific account.  In
   * particular, a failed Apply or Save must not be hidden by a provider reply
   * such as "completed and saved".
   *
   * ACI-01-F2: this reads the execution LEDGER, not the request cache. An
   * attempt is bound to the recipe identity and working revision it was made
   * against, batch items are reconciled one by one, and persistence is only
   * claimed from a `saved: true` observation.
   */
  const failedOperationReport = (): string | null => {
    // Walk backwards so a refusal is only cleared by a LATER success of the
    // exact same item, never by one that happened before it.
    const laterAppliedItems = new Set<string>();
    const unresolvedFailures: Array<{ tool: string; message: string }> = [];
    const unresolvedRefusals: Array<{ tool: string; message: string }> = [];
    const seenRefusals = new Set<string>();
    for (let index = attempts.length - 1; index >= 0; index -= 1) {
      const attempt = attempts[index]!;
      const later = attempts.slice(index + 1);
      if (attempt.observation.ok) {
        for (const item of attempt.items) {
          if (item.status !== 'refused') continue;
          if (laterAppliedItems.has(operationItemKey(item))) continue;
          const message = item.message ?? 'The batch did not apply this edit.';
          const dedupe = `${operationItemKey(item)}\u0000${message}`;
          if (seenRefusals.has(dedupe)) continue;
          seenRefusals.add(dedupe);
          unresolvedRefusals.push({ tool: attempt.tool, message });
        }
        for (const item of attempt.items) {
          if (item.status === 'applied') laterAppliedItems.add(operationItemKey(item));
        }
        continue;
      }
      const failure = attempt.observation as Extract<ShisoObservation, { ok: false }>;
      if (!EDITING_TOOLS.has(attempt.tool)) {
        // A read failure is exploratory: any later verified success supersedes it.
        if (!later.some((entry) => entry.observation.ok)) {
          unresolvedFailures.push({ tool: attempt.tool, message: failure.message });
        }
        continue;
      }
      if (attempt.items.length > 0) {
        // A failed batch is recovered only when every requested item was later
        // applied as the exact same mutation. One recovered item does not
        // clear its siblings.
        if (attempt.items.some((item) => !laterAppliedItems.has(operationItemKey(item)))) {
          unresolvedFailures.push({ tool: attempt.tool, message: failure.message });
        }
        continue;
      }
      const recovered = attempt.tool === 'save_working_recipe'
        // Persistence recovery is the SAME target, the SAME authorized
        // operation and the SAME intended working revision, confirmed by a
        // verified `saved: true` observation. A Save for another recipe, or
        // for a later revision after an intervening edit, is a different
        // persistence outcome and cannot erase this failure. A no-op Save
        // never establishes persistence.
        ? later.some((entry) =>
            entry.observation.ok &&
            entry.tool === 'save_working_recipe' &&
            entry.recipeKey === attempt.recipeKey &&
            entry.signature === attempt.signature &&
            entry.revision === attempt.revision &&
            entry.observation.data['saved'] === true)
        : attempt.tool === 'apply_nutrition_review'
          // Apply is bound to the working revision it intended to apply: a
          // later Apply on a changed working copy is a different operation,
          // and only a verified `applied: true` receipt is recovery.
          ? later.some((entry) =>
              entry.observation.ok &&
              entry.signature === attempt.signature &&
              entry.revision === attempt.revision &&
              entry.observation.data['applied'] === true)
          : attempt.tool === 'apply_nutrition_corrections'
            // A zero-item batch is a successful invocation, not a mutation.
            ? later.some((entry) =>
                entry.observation.ok &&
                entry.signature === attempt.signature &&
                entry.revision === attempt.revision &&
                operationChangedState(entry))
            : later.some((entry) => entry.observation.ok && entry.signature === attempt.signature);
      if (!recovered) unresolvedFailures.push({ tool: attempt.tool, message: failure.message });
    }

    const unresolved = unresolvedFailures.length > 0 || unresolvedRefusals.length > 0;
    if (!unresolved) return null;

    const successfulEditing = attempts
      .filter((entry) =>
        entry.observation.ok &&
        EDITING_TOOLS.has(entry.tool) &&
        ((entry.tool === 'save_working_recipe' || entry.tool === 'create_recipe_draft') || operationChangedState(entry))
      )
      .map((entry) => entry.observation as Extract<ShisoObservation, { ok: true }>);
    const attemptedEditing = attempts.some((entry) => EDITING_TOOLS.has(entry.tool));
    // A successful tool invocation is not a persistence claim: only an
    // observation that reports `saved: true` may be described as a Vault save.
    const saveConfirmed = attempts.some((entry) =>
      entry.observation.ok
      && entry.observation.data['saved'] === true
      && (entry.tool === 'save_working_recipe' || entry.tool === 'create_recipe_draft'));
    const applyConfirmed = attempts.some((entry) =>
      entry.observation.ok &&
      entry.tool === 'apply_nutrition_review' &&
      entry.observation.data['applied'] === true);
    const correctionConfirmed = attempts.some((entry) =>
      entry.observation.ok &&
      entry.tool === 'apply_nutrition_corrections' &&
      operationChangedState(entry));

    const stateLine = saveConfirmed
      ? unresolved
        ? 'A successful Vault-save observation was recorded, but the failed steps above mean the overall request is only partially complete. The successes below are real; the failures above are still outstanding.'
        : 'A successful Vault-save observation was recorded for the applied changes.'
      : applyConfirmed
        ? 'A verified Apply was observed, but no successful Vault-save observation was recorded; nothing is confirmed as persisted.'
        : correctionConfirmed
          ? 'Nutrition corrections were observed in the working review, but no verified Apply or Vault-save observation was recorded; nothing is confirmed as persisted.'
          : attemptedEditing
          ? unresolvedFailures.length === 0
            ? 'The applied changes exist only in the UNSAVED working copy; the refused changes were not applied and nothing is confirmed as persisted.'
            : 'No successful Apply or Vault-save observation was recorded; no recipe change is confirmed by this turn.'
          // Read-only work (research, search, inspection) has no write state to
          // report. Saying "no write operation" here was irrelevant noise.
          : null;
    const successes = successfulEditing.length > 0
      ? `Successful editing observations:\n${successfulEditing.map((entry, index) => {
          const noOp = (entry.tool === 'save_working_recipe' || entry.tool === 'create_recipe_draft') && entry.data['saved'] !== true;
          return `${index + 1}. **${humanShisoToolLabel(entry.tool)}**${noOp ? ' (no-op)' : ''} — ${entry.summary}`;
        }).join('\n')}`
      : null;
    const failureEntries = [
      ...unresolvedFailures.map((entry) => `**${humanShisoToolLabel(entry.tool)}** — ${entry.message}`),
      ...unresolvedRefusals.map((entry) => `**${humanShisoToolLabel(entry.tool)}** refused item — ${entry.message}`),
    ].filter((entry, index, all) => all.indexOf(entry) === index);
    const failures = `Failed or outstanding observations:\n${failureEntries.slice(0, 6).map((entry, index) => `${index + 1}. ${entry}`).join('\n')}`;
    const sections = [
      unresolvedFailures.length > 0
        ? attemptedEditing
          ? 'I could not confirm the full requested operation. I will not report it as complete, applied, or saved.'
          : 'I could not complete the requested step. Nothing was changed.'
        : 'I could not apply every requested ingredient change. The refused changes were not applied and are still outstanding.',
      failures,
      ...(successes !== null ? [successes] : []),
      ...(stateLine !== null ? [stateLine] : []),
    ];
    return sections.join('\n\n');
  };

  /**
   * Truthful final report when the latest targeted objective has no verified
   * intersecting effect. This does NOT decide what SHISO may investigate: the
   * loop has already had its bounded freedom. It only prevents an unrelated
   * receipt or a coverage count from being reported as completion of the
   * requested line.
   */
  const objectiveGapReport = (): string | null => {
    const scope = latestTargetedObjective(attempts);
    if (scope === null) return null;

    let latestCorrectionAttempt: OperationAttempt | null = null;
    for (let index = attempts.length - 1; index >= 0; index -= 1) {
      const entry = attempts[index]!;
      if (entry.tool === 'apply_nutrition_corrections' && entry.recipeKey === scope.recipeKey) {
        latestCorrectionAttempt = entry;
        break;
      }
    }
    if (attempts.some((entry) => receiptEstablishesObjectiveProgress(
      entry,
      scope,
      entry === latestCorrectionAttempt && receiptEstablishesFulfillment(entry),
    ))) return null;

    const saveConfirmed = attempts.some((entry) =>
      entry.observation.ok &&
      entry.recipeKey === scope.recipeKey &&
      entry.observation.data['saved'] === true &&
      (entry.tool === 'save_working_recipe' || entry.tool === 'create_recipe_draft'));
    const applyConfirmed = attempts.some((entry) =>
      entry.observation.ok &&
      entry.recipeKey === scope.recipeKey &&
      entry.tool === 'apply_nutrition_review' &&
      entry.observation.data['applied'] === true);
    const changedElsewhere = attempts.some((entry) =>
      entry.recipeKey === scope.recipeKey && operationChangedState(entry));
    const correctionData = latestCorrectionAttempt?.observation.ok
      ? latestCorrectionAttempt.observation.data
      : null;
    const after = correctionData?.['resolved_count'];
    const total = correctionData?.['total_count'];

    const sections = [
      `No verified effect established the requested change for ${scope.targets.join(', ')}.`,
      changedElsewhere
        ? 'Other editing receipts were verified in this turn, but none intersected the requested target.'
        : 'No line-level editing receipt verified a change in this turn.',
      typeof after === 'number' && typeof total === 'number'
        ? `The working review shows ${after} of ${total} ingredient lines resolved.`
        : null,
      saveConfirmed
        ? 'A verified Vault save was recorded earlier in this turn for the then-current working recipe; it did not establish this targeted line change.'
        : 'Nothing was saved.',
      applyConfirmed
        ? 'A verified Apply was recorded earlier in this turn; it did not establish this targeted line change.'
        : null,
    ].filter((part): part is string => part !== null);
    return sections.join('\n\n');
  };

  /**
   * The last resort when the turn cannot reach the model again. It reports the
   * REAL collected findings instead of a generic budget message.
   */
  const exhaustedReport = (reason: string): ShisoTurnOutcome => {
    if (collected.length === 0) {
      return {
        ok: false,
        state: working,
        message: null,
        status: `${reason} It did not gather any findings before stopping.`,
        toolsUsed,
      };
    }
    return {
      ok: true,
      state: working,
      message: deterministicReport(`${reason} Here is what it actually found before stopping:`),
      status: null,
      toolsUsed,
    };
  };

  /**
   * H-1F. A blocked prerequisite ends the turn IMMEDIATELY.
   *
   * There is no point asking the model to rediscover a fact the browser already
   * knows, and every extra attempt costs a real provider round-trip. The user
   * gets one precise instruction instead of a budget-exhausted transcript.
   */
  const blockedReport = (b: ShisoBlock): ShisoTurnOutcome => ({
    ok: true,
    state: working,
    message:
      `I can't run nutrition yet: ${b.reason}\n\n` +
      `**To fix it:** ${b.recovery}`,
    status: null,
    toolsUsed,
  });

  // Bounded by construction: every iteration either returns, increments a
  // counter the server also enforces, or exhausts the hard ceiling below.
  for (let step = 0; step <= SHISO_LIMITS.maxModelInvocationsPerTurn; step += 1) {
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);
    if (executionAttemptsRemaining === 0) {
      return collected.length > 0
        ? {
            ok: true,
            state: working,
            message: deterministicReport('Shiso reached its provider attempt budget for this message. These results were already verified, so they are yours:'),
            status: null,
            toolsUsed,
          }
        : exhaustedReport('Shiso reached its provider attempt budget for this message.');
    }
    // Reserve the final permitted model invocation for the answer itself. The
    // client sets `finalize` at the ceiling minus one; a tool request returned
    // on that final request is refused by the server rather than restarting the
    // loop. Eight tool steps plus the ninth call for synthesis is the
    // hard-ceiling-preserving contract.
    const outOfModels = modelInvocations >= Math.max(1, SHISO_LIMITS.maxModelInvocationsPerTurn - 1);
    const outOfTools = toolCalls >= SHISO_LIMITS.maxToolCallsPerTurn;

    // Guarantee a report: the FIRST time either budget is spent, spend the next
    // request on finalizing rather than on more work.
    const mustFinalize = outOfModels || outOfTools;
    const sendFinalize = mustFinalize && !finalizeSent;
    if (mustFinalize && finalizeSent) {
      return exhaustedReport(
        outOfModels
          ? 'Shiso reached its reasoning budget for this message.'
          : 'Shiso reached its investigation budget for this message.',
      );
    }
    if (sendFinalize) finalizeSent = true;

    const activeEvidenceGap = evidenceRecoveryActive ? currentEvidenceGap() : null;
    if (evidenceRecoveryActive && activeEvidenceGap === null) evidenceRecoveryActive = false;
    const continuationGap = activeEvidenceGap !== null
      ? formatShisoTaskEvidenceGap(activeEvidenceGap).slice(0, SHISO_LIMITS.maxContinuationWorkingStateChars)
      : undefined;
    const continuation = buildShisoContinuation(
      working,
      deps.workingStateNote,
      continuationGap,
      activeNutritionTaskForPrompt(),
    );
    const taskFacts = serializeShisoTaskEvidence(taskEvidence);
    const body: ShisoTurnRequestBody = {
      turn_version: SHISO_TURN_CONTRACT_VERSION,
      user_message: trimmed,
      // The current user message is appended separately below. Excluding it
      // here avoids duplicating the same instruction in the model context.
      history: working.messages.slice(0, -1).slice(-SHISO_LIMITS.maxHistoryMessages),
      ...(continuation !== undefined ? { continuation } : {}),
      available_tools: currentAvailableTools(),
      context: boundContext(deps.context),
      ...(observation !== undefined ? { observation } : {}),
      ...(collected.length > 0 ? { collected: Object.freeze([...collected]) } : {}),
      ...(taskFacts.length > 0 ? { task_evidence: taskFacts } : {}),
      ...(sendFinalize ? { finalize: true } : {}),
      model_invocations_used: modelInvocations,
      tool_calls_used: toolCalls,
      research_calls_used: researchCalls,
      ...(executionTurnId ? { execution_turn_id: executionTurnId } : {}),
    };
    observation = undefined;

    // Only a real outbound provider call is reported here. There is no token
    // stream and this is deliberately not presented as one.
    deps.onProgress?.({ kind: 'provider', step: modelInvocations + 1 });
    let response: NetworkResponse<ShisoTurnResponse>;
    try {
      // F2-A: freeze the client selection for this objective. The server lease is
      // still authoritative; this prevents an accidental mid-turn change. The
      // existing transport guard covers a selection-read failure exactly as it
      // covers a network failure, so loading/unavailable preferences remain a
      // bounded outcome and never proceed to inference.
      if (!frozenSelectionOptions) {
        frozenSelectionOptions = await buildAiSelectionRequestOptions();
      }
      response = await deps.network.post<ShisoTurnResponse>(
        SHISO_ENDPOINT,
        body as unknown as Record<string, unknown>,
        { ...frozenSelectionOptions, ...(deps.signal ? { signal: deps.signal } : {}) },
      );
    } catch {
      if (deps.signal?.aborted) return cancelled(working, toolsUsed);
      // H-1F: a transport failure must not withhold results already verified.
      return collected.length > 0
        ? {
            ok: true,
            state: working,
            message: deterministicReport('Shiso could not reach the assistant service.'),
            status: null,
            toolsUsed,
          }
        : { ok: false, state: working, message: null, status: 'Shiso could not reach the assistant service.', toolsUsed };
    }

    // A transport may resolve just as cancellation is requested. Discard that
    // response before interpreting it or starting a capability.
    if (deps.signal?.aborted) return cancelled(working, toolsUsed);

    const data: ShisoTurnResponse | undefined = response?.data;
    if (!response || response.ok !== true || data === undefined || data.ok !== true) {
      const failure = data as { code?: unknown; message?: unknown; error?: unknown } | undefined;
      const failureCode = typeof failure?.code === 'string' ? failure.code : '';
      // KCI-01-F3: a model response whose discovery/import arguments were
      // malformed or unreadable is not a provider outage. When an unambiguous
      // application-owned objective exists, execute its validated workflow
      // directly instead of surfacing an empty-argument failure or asking the
      // model to coordinate the operation again.
      if (
        activeRecipeDiscoveryObjective !== null
        && failureCode !== 'cancelled'
        && !deps.signal?.aborted
      ) {
        // The model is not the sole execution coordinator: a model/turn
        // failure cannot block an authorized objective whose mounted
        // discovery/import/save capabilities remain independently executable.
        const workflowOutcome = await completeRecipeDiscoveryWorkflow();
        if (workflowOutcome !== null) return workflowOutcome;
      }
      // Gated routes use the bounded `error` field; provider/turn failures use
      // `message`. Reading both prevents an actionable entitlement/provider
      // reason from collapsing into the generic "unavailable" sentence.
      const message = typeof failure?.message === 'string'
        ? failure.message
        : typeof failure?.error === 'string'
          ? failure.error
          : null;
      const lead = failure?.code === 'budget_exhausted'
        ? "Shiso reached this message's reasoning budget before finishing the full culinary task."
        : message ?? 'Shiso is unavailable right now.';
      // H-1F: the provider failing is NOT a reason to throw away real USDA
      // evidence. This is the case that produced "try a shorter message" while
      // six verified records sat unused in the browser.
      if (collected.length > 0) {
        return {
          ok: true,
          state: working,
          message: deterministicReport(`${lead}\n\nThese results were already verified, so they are yours regardless:`),
          status: null,
          toolsUsed,
        };
      }
      return { ok: false, state: working, message: null, status: lead, toolsUsed };
    }

    let turn = data;
    if (typeof turn.provider_id === 'string' && turn.provider_id.length > 0
      && typeof turn.model === 'string' && turn.model.length > 0) {
      turnProvider = Object.freeze({ providerId: turn.provider_id, model: turn.model });
    }
    if (turn.kind !== 'reply' && turn.kind !== 'tool_request') {
      return {
        ok: false, state: working, message: null,
        status: 'Shiso returned an unreadable response.', toolsUsed,
      };
    }
    if (turn.task_intent !== undefined) {
      deps.nutritionTaskContinuity?.observeTaskIntent?.(turn.task_intent);
      if (turn.task_intent === 'cancel_active_task' || turn.task_intent === 'new_task') {
        deps.nutritionTaskContinuity?.clear();
      }
      if (turn.task_intent === 'cancel_active_task') {
        nutritionAuthorityRevoked = true;
      }
    }
    modelInvocations =
      typeof turn.model_invocations_used === 'number' ? turn.model_invocations_used : modelInvocations + 1;
    toolCalls =
      typeof turn.tool_calls_used === 'number' ? turn.tool_calls_used : toolCalls;
    researchCalls =
      typeof turn.research_calls_used === 'number' ? turn.research_calls_used : researchCalls;
    if (typeof turn.execution_turn_id === 'string' && turn.execution_turn_id.length > 0) {
      executionTurnId = turn.execution_turn_id;
    }
    if (typeof turn.execution_attempts_remaining === 'number') {
      executionAttemptsRemaining = Math.max(0, Math.floor(turn.execution_attempts_remaining));
    }

    if (turn.kind === 'tool_request' && activeRecipeDiscoveryObjective !== null) {
      const proposedArgs = turn.args as unknown as Record<string, unknown>;
      if (
        deps.recipeDiscoveryResume !== undefined
        && (deps.recipeDiscoveryResume.discovered || deps.recipeDiscoveryResume.attempts.length > 0)
        && (turn.tool === 'discover_recipes' || turn.tool === 'import_recipe')
      ) {
        // An explicit retry/resume uses the persisted objective progress,
        // attempt outcomes, bounded fallback and refined discovery. A model
        // tool request must not bypass rejected-source memory or blindly repeat
        // an earlier discovery/import.
        const workflowOutcome = await completeRecipeDiscoveryWorkflow();
        if (workflowOutcome !== null) return workflowOutcome;
      }
      if (!activeRecipeDiscoveryObjective.intent.requiresImport
        && recipeDiscoveryHistory.some(entry => entry.args.tool === 'discover_recipes')) {
        const workflowOutcome = await completeRecipeDiscoveryWorkflow();
        if (workflowOutcome !== null) return workflowOutcome;
      }
      const importedAlready = recipeDiscoveryHistory.some((entry) =>
        entry.args.tool === 'import_recipe' && entry.observation.ok);
      const savedAlready = recipeDiscoveryHistory.some((entry) =>
        entry.args.tool === 'save_working_recipe'
        && entry.observation.ok
        && entry.observation.data['saved'] === true);
      if (turn.tool === 'import_recipe' && activeRecipeDiscoveryObjective.intent.requiresImport && importedAlready) {
        // Never repeat a completed import; finish remaining authorized steps
        // (for example canonical Save) from the actual receipt.
        const workflowOutcome = await completeRecipeDiscoveryWorkflow();
        if (workflowOutcome !== null) return workflowOutcome;
      }
      if (
        turn.tool === 'save_working_recipe'
        && activeRecipeDiscoveryObjective.intent.saveToVault
        && savedAlready
      ) {
        // Never execute a duplicate canonical Save for the same completed
        // objective; report the verified persistence receipt once.
        const workflowOutcome = await completeRecipeDiscoveryWorkflow();
        if (workflowOutcome !== null) return workflowOutcome;
      }
      if (turn.tool === 'discover_recipes') {
        if (!activeRecipeDiscoveryObjective.intent.requiresDiscovery) {
          const workflowOutcome = await completeRecipeDiscoveryWorkflow();
          if (workflowOutcome !== null) return workflowOutcome;
        }
        const query = resolveRecipeDiscoveryQuery(activeRecipeDiscoveryObjective, proposedArgs['query']);
        turn = {
          ...turn,
          args: {
            ...proposedArgs,
            tool: 'discover_recipes',
            query,
          } as unknown as ShisoToolArgs,
        };
      } else if (turn.tool === 'import_recipe' && activeRecipeDiscoveryObjective.intent.requiresImport) {
        const hasCandidate = typeof proposedArgs['candidate_id'] === 'string' && proposedArgs['candidate_id'].trim().length > 0;
        const hasUrl = typeof proposedArgs['url'] === 'string' && proposedArgs['url'].trim().length > 0;
        if (!hasCandidate && !hasUrl) {
          // Missing model arguments are repaired from the trusted objective
          // (direct target, recorded mismatch target or validated candidate)
          // instead of surfacing an empty import refusal or provider error.
          const workflowOutcome = await completeRecipeDiscoveryWorkflow();
          if (workflowOutcome !== null) return workflowOutcome;
        }
      }
    }

    if (turn.kind === 'tool_request') {
      if (deps.signal?.aborted) return cancelled(working, toolsUsed);
      if (nutritionAuthorityRevoked) return nutritionTaskCancelledOutcome();
      // TKC-NSR-01-F3: default-deny nutrition execution against positive
      // application-owned current-turn authority. Provider task_intent,
      // prose, arguments and pending history never create permission.
      const nutritionToolAuthority = checkNutritionExecutionAuthority(turn.tool, deps.toolContext);
      if (!nutritionToolAuthority.ok) {
        if (livePendingNutritionBinding()) return pendingNutritionOutcome(true);
        // TKC-NSR-01-F3: refuse before execution and return a truthful
        // operation_prohibited observation to the bounded model loop. The tool
        // never runs and no provider-facing success receipt can be produced.
        const deniedObservation: ShisoObservation = {
          ok: false,
          tool: turn.tool,
          code: 'operation_prohibited',
          message: nutritionToolAuthority.message ?? 'This nutrition operation is not authorized by an application-owned current-turn nutrition task. Nothing was changed or saved.',
        };
        const deniedCacheKey = cacheKeyFor(turn.args);
        cache.set(deniedCacheKey, deniedObservation);
        if (isNutritionExecutionStateChangingTool(turn.tool)) {
          recordAttempt(turn.args, deniedObservation);
        }
        retain(deniedObservation);
        observation = deniedObservation;
        toolsUsed.push(turn.tool);
        toolCalls += 1;
        deps.onProgress?.({ kind: 'tool', step: toolCalls, tool: turn.tool, ok: false });
        continue;
      }
      // H-1F: refuse a dependent capability the moment a prerequisite is known,
      // WITHOUT spending a model call on a guaranteed-identical failure.
      if (block !== null && block.blocked.includes(turn.tool)) {
        return blockedReport(block);
      }
      const signature = signatureFor(turn.args);
      const cacheKey = cacheKeyFor(turn.args);
      const cached = cache.get(cacheKey);
      if (
        cached !== undefined
        && activeRecipeDiscoveryObjective !== null
        && (turn.tool === 'import_recipe' || turn.tool === 'save_working_recipe')
      ) {
        // A repeated import/save inside an active objective never executes a
        // second mutation. Complete/report from actual receipts instead.
        const workflowOutcome = await completeRecipeDiscoveryWorkflow();
        if (workflowOutcome !== null) return workflowOutcome;
      }
      // A kitchen-context read is LIVE state, not immutable evidence. A stale
      // proposal must be allowed to refresh it once more in the same turn; the
      // previous behavior served the cached context or refused the second read,
      // forcing the owner to send "finish" to restart the operation. Bounded by
      // the same repeat counter so an uncontrolled loop still stops.
      const freshRecoveryRead = turn.tool === 'get_kitchen_context'
        && (cached !== undefined || kitchenRecoveryPending);
      if (freshRecoveryRead) {
        kitchenRecoveryReads += 1;
        kitchenRecoveryPending = false;
        if (kitchenRecoveryReads > 2) {
          return {
            ok: true,
            state: working,
            message: deterministicReport(
              `I stopped because the live kitchen context was refreshed repeatedly without progress (${kitchenRecoveryReads} reads). ` +
              'The last verified state remains available; nothing was changed.',
            ),
            status: null,
            toolsUsed,
          };
        }
        // Fall through to execute against the CURRENT application state.
      } else if (cached !== undefined) {
        // Identical repeat: serve the verified result without spending budget,
        // and without claiming a capability ran that did not run again.
        // H-2S: a SECOND identical failure is terminal — no silent spinning.
        if (turn.tool === 'apply_nutrition_corrections') {
          const data = cached.ok ? cached.data : {};
          const resolved = typeof data['resolved_count'] === 'number' ? data['resolved_count'] : null;
          const total = typeof data['total_count'] === 'number' ? data['total_count'] : null;
          const complete = resolved !== null && total !== null && resolved >= total;
          return {
            ok: true,
            state: working,
            message: `I stopped because the same nutrition correction was requested again; it was not applied a second time. The last verified review showed ${resolved === null || total === null ? 'no new coverage count' : `${resolved} of ${total} ingredient lines resolved`}. ${complete ? 'The review already has complete ingredient coverage.' : 'Review the remaining lines in Advanced Nutrition.'} Earlier valid corrections remain in the unsaved review. Nothing was saved.`,
            status: null,
            toolsUsed,
          };
        }
        if (cached.ok) {
          if (!READ_ONLY_CACHED_CONTINUATION_TOOLS.has(turn.tool)) {
            // A mutation replay must not advance as a harmless read. It already
            // happened once; keep the established terminal refusal (including
            // the Save replay message the H-2 adversarial test expects).
            return {
              ok: true,
              state: working,
              message: deterministicReport(
                `I already verified the same ${humanShisoToolLabel(turn.tool)} request in this message, so I stopped instead of repeating it.`,
              ),
              status: null,
              toolsUsed,
            };
          }
          // A repeated SUCCESSFUL read is evidence, not a terminal event. Serve
          // the cached observation without charging the tool budget, and let the
          // model continue with the same verified facts. Only a genuinely
          // repeated no-progress read (bounded below) may stop the turn.
          const repeats = (cachedRepeatServes.get(cacheKey) ?? 0) + 1;
          if (repeats > 2) {
            return {
              ok: true,
              state: working,
              message: deterministicReport(
                `I stopped because the same ${humanShisoToolLabel(turn.tool)} read produced no new progress after ${repeats} repeats. ` +
                'The verified evidence below remains available; no edit or save occurred.',
              ),
              status: null,
              toolsUsed,
            };
          }
          cachedRepeatServes.set(cacheKey, repeats);
          observation = cached;
          continue;
        }
        const terminal = noteFailure(turn.tool, signature, cached);
        if (terminal !== null) return terminal;
        noteEvidenceToolOutcome(turn.args, cached);
        retain(cached);
        observation = cached;
        continue;
      }
      // The server reserves the tool-call budget for a research-class request
      // (claim research and recipe discovery); all other tools are charged here
      // when they actually execute.
      if (turn.tool !== 'research_culinary' && turn.tool !== 'discover_recipes') toolCalls += 1;
      let executed: ShisoObservation;
      let correctionGrantId: string | undefined;
      if (turn.tool === 'select_vault_recipe' && readOnlyRelationshipSelectionBlocked) {
        executed = {
          ok: false,
          tool: 'select_vault_recipe',
          code: 'operation_prohibited',
          message: 'This is a read-only recipe investigation; changing the active recipe requires an explicit user request to select or open a recipe. The active recipe was not changed. Use get_vault_recipe for candidate details.',
        };
      } else if (turn.tool === 'correct_nutrition_ingredient') {
        const args = turn.args as { readonly line_ref: string; readonly corrected_text: string };
        const normalize = (value: string): string => value
          .toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9\s]/g, ' ')
          .replace(/\s+/g, ' ').trim();
        const intents = exactCorrectionIntents(trimmed, deps.toolContext);
        const intent = intents.find((entry) =>
          entry.line_ref === args.line_ref && normalize(entry.after_text) === normalize(args.corrected_text)
        );
        correctionGrantId = intent !== undefined && deps.toolContext.issueCorrectionAuthorization !== undefined
          ? deps.toolContext.issueCorrectionAuthorization(intent) ?? undefined
          : undefined;
        if (correctionGrantId === undefined) {
          executed = {
            ok: false,
            tool: turn.tool,
            code: 'correction_not_authorized',
            message: 'The current user request does not authorize changing that exact authored ingredient line. No ingredient was changed.',
          };
        } else {
          deps.toolContext.trustedCorrectionGrantId = correctionGrantId;
          try {
            executed = await executeShisoTool(turn.args, deps.toolContext, deps.signal, trimmed);
          } catch {
            executed = { ok: false, tool: turn.tool, code: 'unsupported', message: 'That capability could not be completed.' };
          } finally {
            deps.toolContext.trustedCorrectionGrantId = undefined;
          }
        }
      } else try {
        executed = await executeShisoTool(
          turn.args,
          withTurnProvider(deps.toolContext, turnProvider),
          deps.signal,
          trimmed,
        );
      } catch {
        executed = {
          ok: false,
          tool: turn.tool,
          code: 'unsupported',
          message: 'That capability could not be completed.',
        };
      }
      if (turn.tool === 'propose_kitchen_task' && executed.ok) {
        const proposed = executed.data['kitchen_task'] as import('../core/shiso/protocol').ShisoKitchenTask | undefined;
        if (proposed !== undefined) {
          if (turnForbidsKitchenTask(kitchenTurnAuthority, proposed)) {
            // An explicit global read-only objective or an explicit prohibition
            // of one of the proposed operation groups cannot be bypassed by
            // standing authority, a synthetic model proposal or confirmation
            // fallback within this objective.
            executed = {
              ok: false,
              tool: 'propose_kitchen_task',
              code: 'invalid_request',
              message: 'This message explicitly restricts kitchen changes or the proposed kitchen operation, so the proposed kitchen task was not sent for approval or execution. Nothing was changed.',
            };
          } else {
            // The standing-grant decision is application-owned and bound to the
            // exact normalized task. It never comes from the model or research.
            // A destructive task remains review-only even if a caller's policy
            // callback is accidentally too broad. Standing authority is eligible
            // only when the current instruction explicitly authorizes every
            // material operation group and target in the proposed task.
            const standingAuthorized = turnAuthorizesKitchenTask(kitchenTurnAuthority, proposed)
              && autonomousScopesForTask(proposed) !== null
              && deps.authorizeKitchenTask?.(proposed) === true;
            let approved = standingAuthorized;
            if (!approved) {
              try {
                // Confirmation is the explicit authorization boundary for an
                // unclear/ambiguous objective. A denial ends here; it never
                // falls through to standing authority.
                approved = deps.confirmKitchenTask !== undefined
                  ? await deps.confirmKitchenTask(proposed) === true
                  : false;
              } catch {
                approved = false;
              }
            }
            if (deps.signal?.aborted) return cancelled(working, toolsUsed);
            if (!approved) {
              executed = {
                ok: false,
                tool: 'propose_kitchen_task',
                code: 'kitchen_approval_required',
                message: 'The kitchen task was prepared but the owner did not approve it. Nothing was changed.',
              };
            } else if (deps.toolContext.kitchen === undefined) {
              executed = {
                ok: false,
                tool: 'propose_kitchen_task',
                code: 'kitchen_unavailable',
                message: 'The kitchen owners are not mounted on this surface. Nothing was changed.',
              };
            } else {
              const result = await executeKitchenTask(
                deps.toolContext.kitchen,
                proposed,
                deps.signal,
                standingAuthorized
                  ? () => deps.authorizeKitchenTask?.(proposed) === true
                  : undefined,
                () => !turnForbidsKitchenTask(kitchenTurnAuthority, proposed)
                  && (!standingAuthorized || turnAuthorizesKitchenTask(kitchenTurnAuthority, proposed)),
              );
              if (deps.signal?.aborted) return cancelled(working, toolsUsed);
              if (result.receipts.length > 0) {
                try {
                  deps.onKitchenTaskReceipt?.({
                    ok: result.ok,
                    authorization: standingAuthorized ? 'standing_kitchen_authority' : 'owner_approval',
                    summary: result.summary,
                    receipts: result.receipts.map((entry) => ({
                      tool: entry.tool,
                      operation: entry.data['operation'] === 'meal_plan'
                        || entry.data['operation'] === 'shopping'
                        || entry.data['operation'] === 'cooking'
                        || entry.data['operation'] === 'timer'
                        ? entry.data['operation']
                        : 'other',
                      ...(typeof entry.data['persisted'] === 'boolean' ? { persisted: entry.data['persisted'] } : {}),
                      ...(entry.data['partial'] === true ? { partial: true } : {}),
                      summary: entry.summary,
                    })),
                  });
                } catch {
                  // Presentation cannot change the executed receipt.
                }
              }
              executed = result.ok
                ? {
                    ok: true,
                    tool: 'propose_kitchen_task',
                    summary: result.summary,
                    data: Object.freeze({
                      approved: true,
                      authorization: standingAuthorized ? 'standing_kitchen_authority' : 'owner_approval',
                      receipts: result.receipts,
                    }),
                  }
                : {
                    ok: false,
                    tool: 'propose_kitchen_task',
                    code: 'kitchen_task_failed',
                    message: result.summary,
                  };
            }
          }
        }
      }
      // An already-started operation is not rolled back. Do not retain a late
      // result as the current turn or begin another provider/tool iteration.
      if (deps.signal?.aborted) return cancelled(working, toolsUsed);
      cache.set(cacheKey, executed);
      recordAttempt(turn.args, executed);
      noteRecipeDiscoveryOutcome(turn.args, executed);
      noteEvidenceToolOutcome(turn.args, executed);
      if (turn.tool === 'save_working_recipe' && !executed.ok) {
        // A failed Save persisted nothing. Keep it retryable so a genuinely
        // renewed attempt can be observed; `noteFailure` still terminates two
        // equivalent failures instead of spinning.
        cache.delete(cacheKey);
      }
      const executedFailureCode = executed.ok ? null : (executed as { readonly code: string }).code;
      if (
        turn.tool === 'propose_kitchen_task'
        && (executedFailureCode === 'stale_meal_plan' || executedFailureCode === 'stale_shopping_list')
      ) {
        // The failure is a stale live revision; the next read must be fresh.
        // A stale proposal is the one legitimate recovery signal. Invalidate the
        // cached kitchen state and its repeat counter so the next read executes
        // against fresh application state. This is bounded by the fresh-read
        // counter above; it does not open an unbounded retry loop.
        for (const key of [...cache.keys()]) {
          if (key.includes('get_kitchen_context:')) cache.delete(key);
        }
        kitchenRecoveryPending = true;
      }
      if (executed.ok && STATE_CHANGING_TOOLS.has(turn.tool)) {
        // The working copy (or the active recipe/review) changed; any later
        // attempt is a different revision.
        workingRevision += 1;
        // A mutation invalidates prior read evidence. Re-serving a pre-change
        // review after a successful selection is exactly how coverage appeared
        // to regress. Keep the mutation's own cache entry, but force later
        // reads to execute against the new authoritative state.
        for (const [key, value] of cache) {
          if (key !== cacheKey && EVIDENCE_READ_TOOLS.has(value.tool)) cache.delete(key);
        }
        cachedRepeatServes.clear();
      }
      detectBlock(executed);
      // H-2S: a repeated EQUIVALENT failure ends the turn with a truthful
      // account instead of consuming the rest of the budget.
      {
        const terminal = noteFailure(turn.tool, signature, executed);
        if (terminal !== null) return terminal;
      }
      // A failure is recorded as a bounded finding so the model knows why the
      // step failed, but it must not erase a prior successful structured result.
      // Keep the last successful evidence in the observation slot; the failure
      // summary remains visible in `collected`.
      if (executed.ok) {
        captureShisoTaskEvidence(taskEvidence, executed);
        retain(executed);
        observation = executed;
      } else {
        retain(executed);
        if (observation === undefined || !observation.ok) observation = executed;
      }
      toolsUsed.push(turn.tool);
      deps.onProgress?.({ kind: 'tool', step: toolCalls, tool: turn.tool, ok: executed.ok });
      // Selection and USDA loading are application-state transitions. Give the
      // owning React composition one event-loop turn to commit the selected
      // recipe/review owner before a following tool (for example
      // run_nutrition_analysis) asks for its live ports. This is scheduling
      // only: no timer drives capability work and no second nutrition engine is
      // introduced.
      if (executed.ok && turn.tool === 'select_vault_recipe') {
        activeRecipeAvailable = true;
        const selectedId = typeof executed.data['recipe_id'] === 'string'
          ? executed.data['recipe_id']
          : turn.args.tool === 'select_vault_recipe' ? turn.args.recipe_id : null;
        if (selectedId !== null && selectedId.length > 0) activeRecipeId = selectedId;
      }
      if (executed.ok && (turn.tool === 'select_vault_recipe' || turn.tool === 'load_usda_catalog' || turn.tool === 'create_recipe_draft')) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      if (turn.tool === 'apply_nutrition_corrections' && executed.ok) {
        const before = executed.data['before_resolved_count'];
        const after = executed.data['resolved_count'];
        const total = executed.data['total_count'];
        const currentAttempt = attempts[attempts.length - 1]!;
        const objective: VerifiedObjectiveScope = {
          recipeKey: deps.context.recipeKey,
          targets: requestedOperationTargets(turn.args),
        };
        const currentProgress = receiptEstablishesObjectiveProgress(
          currentAttempt,
          objective,
          receiptEstablishesFulfillment(currentAttempt),
        );
        const priorProgress = attempts
          .slice(0, -1)
          .some((entry) => receiptEstablishesObjectiveProgress(entry, objective));
        const currentStateChanged = operationChangedState(currentAttempt);
        // Objective progress and permission to continue are distinct. An
        // unrelated verified effect is not progress toward a targeted
        // objective, but it may justify bounded alternative investigation.
        // Only when the current receipt changed nothing at all, no prior
        // relevant receipt progressed the objective, and no authoritative
        // fulfillment was supplied to the shared rule does the turn stop here.
        if (!currentProgress && !priorProgress && !currentStateChanged) {
          // A Save earlier in the turn may have persisted an unrelated
          // verified outcome. The stop must not erase that real receipt, and
          // it must not imply persistence that never happened.
          const saveVerifiedEarlier = attempts.some((entry) =>
            entry.observation.ok &&
            entry.observation.data['saved'] === true &&
            (entry.tool === 'save_working_recipe' || entry.tool === 'create_recipe_draft') &&
            entry.recipeKey === deps.context.recipeKey
          );
          const reviewState = saveVerifiedEarlier
            ? 'Earlier valid decisions remain in the review'
            : 'Earlier valid decisions remain in the unsaved review';
          const persistence = saveVerifiedEarlier
            ? 'A verified Vault save was recorded earlier in this turn for the then-current working recipe; this batch did not change that persisted outcome.'
            : 'Nothing was saved.';
          // Keep an earlier refusal visible instead of hiding it behind the
          // no-progress stop. The partial report is receipt-based; it never
          // claims Apply unless an Apply receipt exists.
          const partial = failedOperationReport();
          const detail = partial !== null ? `\n\n${partial}` : '';
          const coverageMoved =
            typeof before === 'number' && typeof after === 'number' && before !== after;
          const stopObservation = coverageMoved
            ? `the batch added no verified effect for the requested target: ${after} of ${typeof total === 'number' ? total : 'an unknown number of'} ingredient lines are resolved`
            : `the batch correction changed nothing in the working review: ${after} of ${typeof total === 'number' ? total : 'an unknown number of'} ingredient lines are resolved`;
          return {
            ok: true,
            state: working,
            message: `I stopped because ${stopObservation}. ${reviewState}; the remaining lines still need evidence this correction could not authenticate. ${persistence}${detail}`,
            status: null,
            toolsUsed,
          };
        }
      }
      continue;
    }

    // CKI-01-F3: a model reply is final only when the verified evidence needed
    // for the current objective is complete. If the ledger still lacks a
    // relationship investigation or the full candidate recipes, keep the reply
    // internal as progress and continue the SAME bounded turn with a concise
    // application evidence requirement. The user never sees the premature
    // promise, and no extra invocation budget is added (the ordinary nine-call
    // ceiling and tool-call ceiling remain authoritative).
    const replyEvidenceGap = currentEvidenceGap();
    const replyDetailIssues = replyEvidenceGap?.detailIssues ?? [];
    const hasUnreadRecipe = replyDetailIssues.some((issue) => !issue.recorded);
    const hasUnresolvedLimitation = replyDetailIssues.some((issue) =>
      issue.recorded && (
        (issue.ingredientsIncomplete && !issue.ingredientsRetrievable)
        || (issue.instructionsIncomplete && !issue.instructionsRetrievable)
      ));
    // If the only remaining issue is an already-notified, unexpandable partial
    // recipe record, allow the final reply and attach the factual limitation
    // below instead of spending the remaining budget re-asking for data the
    // existing tools cannot retrieve. Unread candidates and paginated
    // instructions continue through the bounded recovery loop.
    const acceptNotedLimitation = evidenceRecoveryActive && hasUnresolvedLimitation && !hasUnreadRecipe;
    if (
      replyEvidenceGap !== null
      && !acceptNotedLimitation
      && !sendFinalize
      && modelInvocations < SHISO_LIMITS.maxModelInvocationsPerTurn
      && toolCalls < SHISO_LIMITS.maxToolCallsPerTurn
      && executionAttemptsRemaining !== 0
    ) {
      evidenceRecoveryActive = true;
      continue;
    }
    const replyEvidenceLimitation = replyEvidenceGap !== null
      && replyDetailIssues.some((issue) => issue.recorded && (issue.ingredientsIncomplete || issue.instructionsIncomplete))
      ? formatShisoTaskEvidenceLimitation(replyEvidenceGap)
      : '';
    evidenceRecoveryActive = false;

    // KCI-01-F3: an unambiguous discovery/import objective is owned by the
    // application workflow, not accepted as conversational prose. Complete and
    // report the missing steps through the real mounted ports with actual
    // receipts; never ask the model to promise again or accept a false claim.
    if (activeRecipeDiscoveryObjective !== null) {
      const workflowOutcome = await completeRecipeDiscoveryWorkflow();
      if (workflowOutcome !== null) return workflowOutcome;
    }

    // TKC-NSR-01-F2: a model reply that labels the turn as continuing an old
    // task but executed no nutrition mutation is not completion authority.
    // Present the real pending status and the explicit application Resume
    // action instead of the empty promise.
    if (
      turn.kind === 'reply'
      && turn.task_intent === 'continue_active_task'
      && livePendingNutritionBinding()
      && !attempts.some((attempt) => isNutritionTaskTool(attempt.tool))
    ) {
      return pendingNutritionOutcome(true);
    }

    // A model cannot override the observed correction outcome with a success claim.
    // If the CURRENT user message explicitly authorizes saving but the model
    // replied without calling Save, finish the EXISTING Apply/Save transaction
    // here. This is the same save tool and the same per-turn authorization slot;
    // it is a deterministic completion, not a new write authority.
    let saveFallbackText: string | null = null;
    const successfulImportThisTurn = attempts.some((entry) =>
      entry.tool === 'import_recipe' && entry.observation.ok === true);
    const discoveryIntentForSave = activeRecipeDiscoveryObjective?.intent
      ?? classifyRecipeDiscoveryIntent(trimmed);
    const discoveryImportSaveRequested = discoveryIntentForSave.saveToVault
      && successfulImportThisTurn;
    const saveRequested = (classifySaveIntent(trimmed).authorized || discoveryImportSaveRequested)
      && deps.toolContext.recipe !== null
      && deps.toolContext.saveWorkingRecipe !== undefined
      && !turnRestrictions.readOnly
      && !turnRestrictions.prohibitWorkingReviewMutation
      && !turnRestrictions.prohibitRecipeMutation
      && !turnRestrictions.prohibitApply
      && !turnRestrictions.prohibitSave;
    // The ledger, not the cache, is authoritative for whether a Save was
    // already attempted. A failed Save is deliberately evicted from the cache
    // so it can be retried; that must not cause an automatic fallback Save.
    const saveAttempted = attempts.some((attempt) =>
      attempt.tool === 'save_working_recipe' || attempt.tool === 'create_recipe_draft');
    if (saveRequested && !saveAttempted) {
      const contextNutrition = deps.toolContext.nutrition;
      const needsApply = contextNutrition !== null &&
        contextNutrition.unsaved === true &&
        contextNutrition.workingCopyApplied !== true &&
        deps.toolContext.applyNutritionReview !== undefined;
      let applyOk = true;
      let appliedText = '';
      if (needsApply) {
        let applied: ShisoObservation;
        try {
          applied = await executeShisoTool({ tool: 'apply_nutrition_review' }, deps.toolContext, deps.signal);
        } catch {
          applied = { ok: false, tool: 'apply_nutrition_review', code: 'analysis_unavailable', message: 'The reviewed nutrition could not be applied.' };
        }
        if (deps.signal?.aborted) return cancelled(working, toolsUsed);
        cache.set(cacheKeyFor({ tool: 'apply_nutrition_review' }), applied);
        recordAttempt({ tool: 'apply_nutrition_review' }, applied);
        if (applied.ok) workingRevision += 1;
        retain(applied);
        toolsUsed.push('apply_nutrition_review');
        applyOk = applied.ok;
        appliedText = applied.ok ? applied.summary : (applied as Extract<ShisoObservation, { ok: false }>).message;
      }
      if (applyOk) {
        let saved: ShisoObservation;
        try {
          saved = await executeShisoTool({ tool: 'save_working_recipe' }, deps.toolContext, deps.signal);
        } catch {
          saved = { ok: false, tool: 'save_working_recipe', code: 'save_unavailable', message: 'The recipe could not be saved.' };
        }
        if (deps.signal?.aborted) return cancelled(working, toolsUsed);
        cache.set(cacheKeyFor({ tool: 'save_working_recipe' }), saved);
        recordAttempt({ tool: 'save_working_recipe' }, saved);
        retain(saved);
        toolsUsed.push('save_working_recipe');
        saveFallbackText = [appliedText, saved.ok ? saved.summary : (saved as Extract<ShisoObservation, { ok: false }>).message]
          .filter((part) => part.length > 0)
          .join(' ');
      } else {
        saveFallbackText = appliedText;
      }
    }
    const correction = [...cache.values()].reverse().find((item) => item.tool === 'apply_nutrition_corrections');
    let latestCorrectionIndex = -1;
    for (let index = attempts.length - 1; index >= 0; index -= 1) {
      if (attempts[index]!.tool === 'apply_nutrition_corrections') {
        latestCorrectionIndex = index;
        break;
      }
    }
    const latestCorrectionAttempt = latestCorrectionIndex >= 0 ? attempts[latestCorrectionIndex]! : null;
    const activeObjective = latestTargetedObjective(attempts);
    // The correction summary may stand in for the model only when the latest
    // correction is the turn's last mutation AND it actually addressed the
    // objective. A later alternative (for example a verified source selection)
    // or a prior relevant receipt must not be overwritten by an unrelated
    // correction summary.
    const latestCorrectionRelevant = latestCorrectionAttempt !== null && (
      activeObjective === null ||
      receiptEstablishesObjectiveProgress(
        latestCorrectionAttempt,
        activeObjective,
        receiptEstablishesFulfillment(latestCorrectionAttempt),
      )
    );
    const correctionOnly = correction !== undefined &&
      latestCorrectionAttempt !== null &&
      latestCorrectionIndex === attempts.length - 1 &&
      latestCorrectionRelevant &&
      !toolsUsed.some((tool) => tool === 'apply_ingredient_edits' || tool === 'save_working_recipe');
    const applyConfirmationWithoutAction = /^(?:yes[, ]*|please )?apply(?: (?:it|them|those|all|the corrections|the estimates|the changes))?[.!]?$/i.test(trimmed) && !toolsUsed.some(tool => EDITING_TOOLS.has(tool));
    const observedFailureText = failedOperationReport();
    const appliedReview = [...cache.values()].reverse().find((item): item is Extract<ShisoObservation, { ok: true }> =>
      item.ok && (item.tool === 'apply_nutrition_review' || item.tool === 'apply_nutrition_corrections'));
    const saveObserved = [...cache.values()].some((finding): finding is Extract<ShisoObservation, { ok: true }> =>
      finding.ok
      && (finding.tool === 'save_working_recipe' || finding.tool === 'create_recipe_draft')
      && finding.data['saved'] === true);
    const applyWithoutSaveText = appliedReview && !saveObserved && /\b(?:saved|persisted|written|vault)\b/i.test(turn.text ?? '')
      ? `${appliedReview.summary} No successful Vault-save observation was recorded, so nothing is confirmed persisted.`
      : null;
    // A targeted objective is never fulfilled by an unrelated receipt or by a
    // coverage count alone. This report is receipt-based and never claims Apply.
    const objectiveGapText = objectiveGapReport();
    const observedTexts = [observedFailureText, applyWithoutSaveText, objectiveGapText]
      .filter((part): part is string => part !== null);
    let text = saveFallbackText !== null
      ? [saveFallbackText, ...observedTexts].join('\n\n')
      : observedTexts.length > 0
        ? observedTexts.join('\n\n')
        : (applyConfirmationWithoutAction
        ? 'No changes were applied to the working recipe in this turn. Suggestions are still pending. Review the accepted nutrition and use Apply; Save to Vault remains a separate action.'
        : correctionOnly
        ? correction.ok
          ? `${correction.summary} ${correction.data['applied_count'] === 0 ? 'No additional source corrections were applied. Suggestions are not validated changes; accepted AI estimates already in the review remain available.' : 'These corrections are in the unsaved review. Use Apply to update the working recipe.'} Nothing was saved to Vault.`
          : `${(correction as { message: string }).message} No nutrition correction was confirmed and nothing was saved.`
        : typeof turn.text === 'string' ? turn.text : '');
    if (replyEvidenceLimitation.length > 0 && !text.includes(replyEvidenceLimitation)) {
      text = text.length > 0 ? `${text}\n\n${replyEvidenceLimitation}` : replyEvidenceLimitation;
    }
    if (text.length === 0) {
      return exhaustedReport('Shiso returned an empty reply.');
    }

    const bound = bindProposals(
      Array.isArray(turn.proposals) ? (turn.proposals as ShisoProposal[]) : [],
      deps.context,
    );
    working = {
      messages: Object.freeze([
        ...working.messages,
        { role: 'assistant' as const, text, proposalCount: bound.length },
      ]).slice(-SHISO_LIMITS.maxStoredMessages) as readonly ShisoConversationMessage[],
      proposals: Object.freeze([...working.proposals, ...bound]),
      findings: working.findings,
    };
    return {
      ok: true,
      state: working,
      message: text,
      status: null,
      toolsUsed,
    };
  }

  return exhaustedReport('Shiso could not finish this message within its budget.');
}

export { SHISO_CONVERSATION_VERSION };
