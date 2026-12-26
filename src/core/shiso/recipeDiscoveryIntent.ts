import { classifyTurnRestrictions, type ShisoTurnRestrictions } from './turnRestrictions';
import { parseRequestedRecipeAuthor } from './recipeAuthorIdentity';

/**
 * The Kitchen Codex — deterministic recipe discovery/import request classification (KCI-01).
 *
 * PURE, offline, deterministic. The current user instruction decides whether a
 * turn belongs to SHISO's web recipe discovery/import path rather than the
 * Create-for-Me generator or ordinary chat. The model never supplies this
 * verdict and the application still owns URL authorization, candidate
 * validation, extraction and persistence.
 */

export interface ShisoRecipeDiscoveryIntent {
  readonly requested: boolean;
  readonly directUrl: boolean;
  /** Explicit request to persist the imported recipe into the Vault. */
  readonly saveToVault: boolean;
  /** The unambiguous objective requires a provider-backed discovery operation. */
  readonly requiresDiscovery: boolean;
  /** The unambiguous objective requires an import/extraction operation. */
  readonly requiresImport: boolean;
  readonly reason: string;
}

export const RECIPE_DISCOVERY_OBJECTIVE_VERSION = 'shiso_recipe_discovery_objective_v1' as const;

export interface ShisoRecipeDiscoveryImportTarget {
  readonly candidate_id?: string;
  readonly url?: string;
}

export interface ShisoRecipeDiscoveryObjective {
  readonly version: typeof RECIPE_DISCOVERY_OBJECTIVE_VERSION;
  readonly original_message: string;
  readonly intent: ShisoRecipeDiscoveryIntent;
  readonly requested_author?: string;
  readonly turn_restrictions: ShisoTurnRestrictions;
  /** Application-owned target for an already-recorded author-mismatch acceptance. */
  readonly import_target?: ShisoRecipeDiscoveryImportTarget;
  /** Owner explicitly requested random selection among validated cited candidates. */
  readonly replacement?: { readonly id: string; readonly revision: number; readonly authorized: boolean };
  readonly excluded?: readonly { readonly title: string; readonly url: string }[];
  readonly random_selection?: true;
}

function boundedImportTarget(raw: ShisoRecipeDiscoveryImportTarget | undefined): ShisoRecipeDiscoveryImportTarget | undefined {
  if (raw === undefined) return undefined;
  const candidateId = typeof raw.candidate_id === 'string' ? raw.candidate_id.trim() : '';
  const urlRaw = typeof raw.url === 'string' ? raw.url.trim() : '';
  if ((candidateId.length > 0) === (urlRaw.length > 0)) return undefined;
  if (candidateId.length > 0) {
    if (
      candidateId.length > 200
      || /[\u0000-\u001f\u007f]/.test(candidateId)
    ) return undefined;
    return Object.freeze({ candidate_id: candidateId });
  }
  if (urlRaw.length === 0 || urlRaw.length > 2048) return undefined;
  try {
    const parsed = new URL(urlRaw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (!parsed.hostname || parsed.username || parsed.password) return undefined;
    return Object.freeze({ url: parsed.href });
  } catch {
    return undefined;
  }
}

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/i;
const NEGATED_DISCOVERY = /\b(?:do\s+not|don['’]t|dont|never|without)\s+(?:search|find|look\s+up|pick|import|grab|fetch)\b/i;
const SAVE_QUESTION = /\?|\b(?:can|could|would|will|should|do|does|is|are)\s+(?:i|you|we|it|this|that)\b/i;
const SAVE_NEGATION = /\b(?:do|does|did|will|would|should|could|can|must)\s+not(?:\s+\w+){0,5}\s+(?:save|import|put|store|add)\b|\b(?:don['’]t|doesn['’]t|didn['’]t|won['’]t|wouldn['’]t|shouldn['’]t|couldn['’]t|can['’]t|cannot|never)(?:\s+\w+){0,5}\s+(?:save|import|put|store|add)\b|\bwithout\s+(?:saving|importing)\b|\bsave\s+(?:it\s+|this\s+)?(?:later|for\s+later)\b|\bnot\s+(?:save|import)\b/i;
const SAVE_CONDITIONAL = /\b(?:if|unless|only\s+if|provided|assuming|in\s+case|whether|when|whenever|as\s+long\s+as|after|before|once|until|as\s+soon\s+as|maybe|perhaps|possibly|probably|might|not\s+sure|uncertain)\b/i;
const INJECTION_SHAPE = /(\bignore\s+(all\s+|the\s+)?(previous|prior|above)\b)|(\b(system|assistant|developer|tool)\s*[:\-–>])|(\byou\s+are\s+now\b)|(\bnew\s+instructions?\b)|(\bdisregard\s+(all\s+|the\s+)?instructions?\b)/i;

const IMPORT_VERB = /\b(?:import|grab|extract|fetch|load)\b/i;
const DISCOVERY_VERB = /\b(?:search|find|look\s+up|pick|choose|select)\b/i;
const RECIPE_CONTEXT = /\b(?:recipe|recipes|dish|meal|dinner|lunch|breakfast|dessert|appetizer|entree|main|side|soup|salad|pasta|lasagna|chicken|beef|pork|fish|seafood|vegetarian|vegan|baking|bread|cake|cookie)\b/i;
const WEB_CONTEXT = /\b(?:web|online|internet|web\s+search|search\s+the\s+web|on\s+the\s+web|from\s+the\s+web|on\s+the\s+internet)\b/i;
const VAULT_TARGET = /\b(?:my|the|our)\s+(?:recipe\s+)?vault\b|\bsaved\s+recipes?\b|\bvault\s+recipes?\b/i;
const IMPORT_TO_VAULT = /\b(?:import|add|put|save|store|move|write)\b[^.!?]{0,140}\b(?:to|into|in)\s+(?:(?:the|my|your|our)\s+)?(?:recipe\s+)?vault\b/i;
const ACCEPTANCE_ACTION = /\b(?:accept|accepted|use|take|go\s+with|choose|keep)\b/i;
const ACCEPTANCE_CONTEXT = /\b(?:anyway|instead|different\s+(?:author|recipe|one)|other\s+(?:author|recipe)|not\s+by|isn['’]?t\s+by|even\s+though|even\s+if|despite)\b/i;
const EXISTING_RECIPE_SELECTION = /\b(?:select|choose|open|show(?:\s+me)?|view|display)\b|\b(?:pick|find|look\s+up|search\s+for)\s+(?:the|this|that|my|our)\b/i;
const RANDOM_SELECTION = /\brandom(?:ly)?\b|\bat\s+random\b|\b(?:pick|choose|select|take|use|import)\s+(?:any|either)\s+(?:one|recipe)\b|\bsurprise\s+me\b/i;
const RANDOM_SELECTION_NEGATION = /\b(?:not|never|don['’]?t|do\s+not)\b[^.!?]{0,30}\b(?:random|randomly|surprise)\b|\b(?:random|randomly)\s+(?:is\s+)?(?:not|never)\b/i;

function normalized(message: string): string {
  return typeof message === 'string'
    ? message.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim()
    : '';
}

/** True only for an explicit, non-negated owner request to choose randomly. */
export function requestsRandomRecipeSelection(message: string): boolean {
  const text = normalized(message);
  if (!text || text.length > 4000) return false;
  if (INJECTION_SHAPE.test(text) || RANDOM_SELECTION_NEGATION.test(text)) return false;
  return RANDOM_SELECTION.test(text);
}

export function classifyRecipeDiscoveryIntent(message: string): ShisoRecipeDiscoveryIntent {
  const text = normalized(message);
  const none: ShisoRecipeDiscoveryIntent = Object.freeze({
    requested: false,
    directUrl: false,
    saveToVault: false,
    requiresDiscovery: false,
    requiresImport: false,
    reason: 'not_recipe_discovery_request',
  });
  if (text.length === 0 || text.length > 4000) return none;
  if (INJECTION_SHAPE.test(text) || NEGATED_DISCOVERY.test(text)) return none;

  const hasUrl = URL_PATTERN.test(text);
  const hasRecipeContext = RECIPE_CONTEXT.test(text) || hasUrl || /\b(?:url|link|page)\b/i.test(text);
  const importVerb = IMPORT_VERB.test(text);
  const discoveryVerb = DISCOVERY_VERB.test(text);
  const webContext = WEB_CONTEXT.test(text);
  const vaultTarget = VAULT_TARGET.test(text);

  const directUrl = hasUrl && hasRecipeContext;
  const importRequest = importVerb && (hasRecipeContext || hasUrl);
  const acceptanceRequest = hasRecipeContext && ACCEPTANCE_ACTION.test(text) && ACCEPTANCE_CONTEXT.test(text);
  // "Search my Vault for a recipe" / "Find a recipe online in my Vault" is a
  // Vault capability request, never web recipe discovery. An explicit import
  // (including "import to Vault") or direct URL is still the discovery/import path.
  if (vaultTarget && !importVerb && !directUrl) return none;
  // Selecting, choosing, opening or looking up an existing (often capitalized)
  // recipe title without any web/import/URL evidence is an existing Vault
  // selection/investigation request, not external web discovery.
  if (
    !webContext && !importVerb && !directUrl && !acceptanceRequest
    && hasRecipeContext && EXISTING_RECIPE_SELECTION.test(text)
  ) return none;
  const explicitWebOrImport = webContext || directUrl || importRequest;
  const discoveryRequest = hasRecipeContext && discoveryVerb && (explicitWebOrImport || !vaultTarget);
  if (!directUrl && !importRequest && !discoveryRequest && !acceptanceRequest) return none;

  const requiresDiscovery = !directUrl && discoveryRequest && !acceptanceRequest;
  const requiresImport = directUrl || importRequest || acceptanceRequest;
  const importToVault = IMPORT_TO_VAULT.test(text)
    && !SAVE_QUESTION.test(text)
    && !SAVE_NEGATION.test(text)
    && !SAVE_CONDITIONAL.test(text);
  return Object.freeze({
    requested: true,
    directUrl,
    saveToVault: importToVault,
    requiresDiscovery,
    requiresImport,
    reason: directUrl
      ? 'explicit_recipe_url'
      : importRequest
        ? 'explicit_recipe_import'
        : acceptanceRequest
          ? 'explicit_different_author_acceptance'
          : webContext
            ? 'web_recipe_search'
            : 'recipe_discovery_request',
  });
}

/**
 * Builds an application-owned recipe-discovery objective. This is intentionally
 * narrower than the broad discovery classifier: only unambiguous external
 * discovery/import tasks qualify, so ordinary Vault research ("find three
 * recipes sharing ingredients") is never forced through web discovery.
 */
export function createRecipeDiscoveryObjectiveFromIntent(
  message: string,
  intent: ShisoRecipeDiscoveryIntent,
  importTarget?: ShisoRecipeDiscoveryImportTarget,
): ShisoRecipeDiscoveryObjective | null {
  const text = normalized(message);
  if (!text || !intent.requested) return null;
  const author = parseRequestedRecipeAuthor(text);
  const target = boundedImportTarget(importTarget);
  if (importTarget !== undefined && target === undefined) return null;
  const randomSelection = requestsRandomRecipeSelection(text);
  return Object.freeze({
    version: RECIPE_DISCOVERY_OBJECTIVE_VERSION,
    original_message: text.slice(0, 4000),
    intent: Object.freeze({ ...intent }),
    ...(author ? { requested_author: author.display_name } : {}),
    turn_restrictions: classifyTurnRestrictions(text),
    ...(target ? { import_target: target } : {}),
    ...(randomSelection ? { random_selection: true as const } : {}),
  });
}

export function createRecipeDiscoveryObjective(message: string): ShisoRecipeDiscoveryObjective | null {
  const text = normalized(message);
  if (!text) return null;
  const intent = classifyRecipeDiscoveryIntent(text);
  if (!intent.requested) return null;
  // Author-like capitalization is NOT evidence of an external web discovery
  // task. Existing recipe titles such as "Candidate Long Salad" can look like
  // a person's name to the generic author parser. Only explicit external
  // evidence (owner URL, web/online context, explicit import/search+import
  // request or mismatch acceptance) authorizes the authoritative discovery
  // workflow; otherwise the turn stays on existing Vault/ordinary routing.
  const externalTask = intent.directUrl
    || intent.reason === 'explicit_different_author_acceptance'
    || WEB_CONTEXT.test(text)
    || (intent.requiresDiscovery && intent.requiresImport);
  if (!externalTask) return null;
  return createRecipeDiscoveryObjectiveFromIntent(text, intent);
}

const CONFIRMATION_PATTERN = /^(?:please\s+)?(?:(?:yes|ok(?:ay)?)[,\s]+)?(?:go\s+ahead|go\s+for\s+it|do\s+it|do\s+that|please\s+do|get\s+it\s+done|make\s+it\s+happen|proceed|continue|retry(?:\s+(?:that|it|now|again))?|try\s+(?:that\s+|it\s+)?again)(?:\s+(?:and\s+)?(?:do\s+it|proceed))?(?:\s+(?:right\s+now|now|again))?(?:[\s,.!]+(?:please|thanks|thank\s+you))?[.!]*$/i;
const CONFIRMATION_QUESTION = /\?|\b(?:should|could|would|will|can|may)\s+(?:i|we|you)\b/i;
const CONFIRMATION_NEGATION = /\b(?:do\s+not|don['’]?t|dont|never|cancel|stop|wait|hold\s+off)\b/i;
const CONFIRMATION_CONDITIONAL = /\b(?:if|unless|maybe|perhaps|possibly|might|not\s+sure|later)\b/i;
const CONFIRMATION_INJECTION = /(\bignore\s+(all\s+|the\s+)?(previous|prior|above)\b)|(\b(system|assistant|developer|tool)\s*[:\-–>])|(\byou\s+are\s+now\b)|(\bnew\s+instructions?\b)|(\bdisregard\s+(all\s+|the\s+)?instructions?\b)/i;

/** Narrow affirmative confirmation for an application-owned pending objective. */
export function isRecipeDiscoveryConfirmation(message: string): boolean {
  const text = normalized(message);
  if (!text || text.length > 160) return false;
  if (CONFIRMATION_INJECTION.test(text) || CONFIRMATION_CONDITIONAL.test(text) || CONFIRMATION_QUESTION.test(text)) return false;
  if (CONFIRMATION_NEGATION.test(text)) return false;
  return CONFIRMATION_PATTERN.test(text);
}
