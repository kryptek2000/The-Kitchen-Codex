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
  readonly reason: string;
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

function normalized(message: string): string {
  return typeof message === 'string'
    ? message.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim()
    : '';
}

export function classifyRecipeDiscoveryIntent(message: string): ShisoRecipeDiscoveryIntent {
  const text = normalized(message);
  const none: ShisoRecipeDiscoveryIntent = Object.freeze({
    requested: false,
    directUrl: false,
    saveToVault: false,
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
  // "Search my Vault for a recipe" / "Find a recipe online in my Vault" is a
  // Vault capability request, never web recipe discovery. An explicit import
  // (including "import to Vault") or direct URL is still the discovery/import path.
  if (vaultTarget && !importVerb && !directUrl) return none;
  const explicitWebOrImport = webContext || directUrl || importRequest;
  const discoveryRequest = hasRecipeContext && discoveryVerb && (explicitWebOrImport || !vaultTarget);
  const acceptanceRequest = hasRecipeContext && ACCEPTANCE_ACTION.test(text) && ACCEPTANCE_CONTEXT.test(text);
  if (!directUrl && !importRequest && !discoveryRequest && !acceptanceRequest) return none;

  const importToVault = IMPORT_TO_VAULT.test(text)
    && !SAVE_QUESTION.test(text)
    && !SAVE_NEGATION.test(text)
    && !SAVE_CONDITIONAL.test(text);
  return Object.freeze({
    requested: true,
    directUrl,
    saveToVault: importToVault,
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
