/**
 * The Kitchen Codex — requested recipe-author identity (KCI-01-F1).
 *
 * PURE, offline, deterministic. A named-author request is an application-owned
 * constraint derived ONLY from the owner's raw message. It is carried through
 * discovery, candidate selection, extraction, working-recipe creation and save
 * authorization, and compared ONLY against reliable source-authored evidence
 * (structured JSON-LD author / source meta author), never against search-result
 * membership, model prose, page mentions, publisher names or hostnames.
 */

export type ShisoAuthorEvidenceSource = 'json_ld_author' | 'meta_author' | 'visible_byline';

export interface ShisoAuthorEvidence {
  readonly name: string;
  readonly source: ShisoAuthorEvidenceSource;
}

export interface ShisoRequestedRecipeAuthor {
  readonly display_name: string;
  readonly source: 'owner_request';
}

export type ShisoAuthorIdentityStatus =
  | 'not_constrained'
  | 'verified_match'
  | 'missing'
  | 'ambiguous'
  | 'mismatch'
  | 'accepted_different';

export interface ShisoImportedAuthorIdentity {
  readonly requested_author?: string;
  readonly extracted_authors: readonly string[];
  readonly status: ShisoAuthorIdentityStatus;
  readonly accepted_different?: true;
}

export interface ShisoAuthorMismatchOffer {
  readonly candidate_id?: string;
  readonly url?: string;
  readonly requested_author: string;
  readonly extracted_authors: readonly string[];
  readonly source_name?: string;
  readonly status: 'missing' | 'ambiguous' | 'mismatch';
}

export interface ShisoAuthorMismatchAcceptance {
  readonly accepted: boolean;
  readonly reason: string;
}

const NON_AUTHOR_TOKENS: ReadonlySet<string> = new Set([
  // grammar / request words
  'a', 'an', 'the', 'and', 'or', 'but', 'for', 'with', 'without', 'to', 'in', 'on', 'at', 'of', 'by', 'from', 'into', 'onto',
  'this', 'that', 'these', 'those', 'it', 'its', 'one', 'ones', 'any', 'some', 'random', 'please', 'then', 'also',
  'search', 'find', 'look', 'lookup', 'pick', 'choose', 'select', 'import', 'save', 'add', 'put', 'store', 'use', 'accept', 'take', 'keep', 'go',
  'make', 'create', 'cook', 'bake', 'prepare', 'get', 'fetch', 'grab', 'extract', 'open', 'show', 'give', 'want', 'need', 'online', 'web', 'internet',
  'site', 'website', 'page', 'blog', 'vault', 'recipe', 'recipes', 'dish', 'dishes', 'meal', 'meals', 'dinner', 'lunch', 'breakfast', 'dessert',
  'main', 'side', 'course', 'cuisine', 'author', 'writer', 'chef', 'chefs', 'by', 'best', 'easy', 'quick', 'fast', 'simple', 'healthy',
  'authentic', 'classic', 'homemade', 'traditional', 'new', 'another', 'copycat', 'slow', 'cooker', 'instant', 'pot', 'air', 'fried', 'baked',
  'grilled', 'roasted', 'sauteed', 'steamed', 'vegan', 'vegetarian', 'glutenfree', 'gluten', 'free', 'lowcarb', 'keto', 'paleo',
  'italian', 'french', 'mexican', 'thai', 'chinese', 'japanese', 'indian', 'american', 'mediterranean', 'greek', 'spanish', 'korean',
  'vietnamese', 'german', 'british', 'irish', 'southern', 'cajun', 'creole', 'middle', 'eastern', 'asian', 'european',
  'chicken', 'beef', 'pork', 'fish', 'seafood', 'lamb', 'turkey', 'pasta', 'lasagna', 'soup', 'salad', 'cake', 'cookies', 'cookie', 'bread',
  'rice', 'beans', 'vegetable', 'vegetables', 'cheese', 'egg', 'eggs', 'sauce', 'stew', 'sandwich', 'pizza', 'taco', 'tacos', 'curry', 'noodle', 'noodles',
  'favorite', 'famous', 'popular', 'top', 'great', 'good', 'tasty', 'delicious', 'yummy',
  // common dish / ingredient / relationship words that are never personal names
  'tikka', 'masala', 'scampi', 'stroganoff', 'cacciatore', 'benedict', 'wellington', 'parmesan',
  'parmigiana', 'teriyaki', 'ramen', 'sushi', 'burger', 'burgers', 'burrito', 'burritos', 'quesadilla',
  'paella', 'risotto', 'gnocchi', 'carbonara', 'bolognese', 'alfredo', 'pesto', 'hummus', 'falafel',
  'kebab', 'shawarma', 'biryani', 'vindaloo', 'korma', 'tandoori', 'naan', 'dumpling', 'dumplings',
  'tempura', 'sashimi', 'kimchi', 'chowder', 'gumbo', 'jambalaya', 'pancake', 'pancakes', 'waffle',
  'waffles', 'omelet', 'omelette', 'frittata', 'quiche', 'crepe', 'crepes', 'brownie', 'brownies',
  'muffin', 'muffins', 'scone', 'scones', 'cupcake', 'cupcakes', 'smoothie', 'oatmeal', 'porridge',
  'shrimp', 'prawn', 'prawns', 'lobster', 'crab', 'scallop', 'scallops', 'mussel', 'mussels', 'clam',
  'clams', 'squid', 'calamari', 'tofu', 'tempeh', 'chickpea', 'chickpeas', 'lentil', 'lentils', 'quinoa',
  'my', 'your', 'our', 'their', 'his', 'her', 'mom', 'mother', 'dad', 'father', 'grandma', 'grandmother',
  'grandpa', 'grandfather', 'family', 'friend', 'friends', 'someone', 'somebody', 'anyone', 'everyone',
  // organization / publisher words (never sufficient as personal authorship)
  'kitchen', 'test', 'tests', 'media', 'network', 'food', 'tv', 'show', 'group', 'inc', 'llc', 'ltd', 'co', 'company',
  'official', 'team', 'studio', 'studios', 'productions', 'foundation', 'channel', 'magazine', 'magazines', 'publishing', 'publisher',
  'press', 'books', 'editing', 'editorial', 'digital', 'online', 'brand', 'brands',
]);

const NAME_SUFFIXES: ReadonlySet<string> = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);
const NAME_PREFIXES: ReadonlySet<string> = new Set(['chef', 'chefs', 'author', 'authors', 'writer', 'writers', 'cook', 'by', 'from', 'recipe', 'recipes', 'the', 'a', 'an']);
const ORG_WORDS: ReadonlySet<string> = new Set([
  'kitchen', 'test', 'media', 'network', 'food', 'tv', 'show', 'group', 'inc', 'llc', 'ltd', 'co', 'company',
  'official', 'team', 'studio', 'studios', 'productions', 'foundation', 'channel', 'magazine', 'publishing', 'publisher',
  'press', 'books', 'editing', 'editorial', 'digital', 'brand', 'brands',
]);

function normalizedText(message: string): string {
  return typeof message === 'string'
    ? message.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim()
    : '';
}

function stripUrls(text: string): string {
  return text.replace(/\bhttps?:\/\/[^\s<>"'`]+/gi, ' ');
}

function stripOuterPunctuation(token: string): string {
  return token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/** Normalizes a name into accent/punctuation/case-folded tokens. */
export function normalizeAuthorNameTokens(name: string): string[] {
  const decomposed = typeof name === 'string'
    ? name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    : '';
  const withoutPossessive = decomposed.replace(/['’]s\b/gi, '');
  const words = withoutPossessive
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const cleaned = words
    .map((word) => word.replace(/^['’]+|['’]+$/g, ''))
    .filter(Boolean);
  while (cleaned.length > 0 && NAME_PREFIXES.has(cleaned[0]!)) cleaned.shift();
  while (cleaned.length > 0 && NAME_SUFFIXES.has(cleaned[cleaned.length - 1]!)) cleaned.pop();
  return cleaned.filter((token) => token.length > 0 && !NAME_PREFIXES.has(token));
}

function isInitial(token: string): boolean {
  return token.length === 1;
}

/**
 * Generic name-equivalence check for legitimate author-name variations:
 * case/diacritic/punctuation folding, honorifics/suffixes, comma-order swaps,
 * middle initials, and a single quoted/nickname or middle-name token.
 * Never matches a publisher/organization expansion merely by containment.
 */
export function authorNamesMatch(left: string, right: string): boolean {
  const a = normalizeAuthorNameTokens(left);
  const b = normalizeAuthorNameTokens(right);
  if (a.length === 0 || b.length === 0) return false;
  if (a.length === b.length && a.every((token, index) => token === b[index])) return true;
  if (a.length === b.length) {
    const sortedA = [...a].sort();
    const sortedB = [...b].sort();
    if (sortedA.every((token, index) => token === sortedB[index])) return true;
  }
  const withoutInitials = (tokens: readonly string[]) => tokens.filter((token) => !isInitial(token));
  const aCore = withoutInitials(a);
  const bCore = withoutInitials(b);
  if (aCore.length > 0 && bCore.length > 0 && aCore.length === bCore.length) {
    if (aCore.every((token, index) => token === bCore[index])) return true;
    if ([...aCore].sort().every((token, index) => token === [...bCore].sort()[index])) return true;
  }
  const shorter = aCore.length <= bCore.length ? aCore : bCore;
  const longer = aCore.length <= bCore.length ? bCore : aCore;
  if (shorter.length >= 2 && longer.length === shorter.length + 1) {
    const extra = longer.filter((token) => !shorter.includes(token));
    if (extra.length === 1 && !ORG_WORDS.has(extra[0]!)) {
      let start = 0;
      while (start < longer.length && longer[start] !== shorter[0]) start += 1;
      if (start + shorter.length <= longer.length
        && shorter.every((token, index) => longer[start + index] === token)) {
        return true;
      }
    }
  }
  return false;
}

function isNonAuthorToken(token: string): boolean {
  const normalized = token.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return NON_AUTHOR_TOKENS.has(normalized) || NAME_PREFIXES.has(normalized);
}

function sanitizeAuthorCapture(raw: string): string | null {
  let text = raw.replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  text = text.replace(/['’]s$/i, '').replace(/['’]$/, '').trim();
  let rawTokens = text.split(/\s+/).map(stripOuterPunctuation).filter(Boolean);
  if (rawTokens.length === 0) return null;
  // Remove request/honorific words before the name and trailing descriptor or
  // suffix words after it (e.g. "Find Ina Garten" -> "Ina Garten";
  // "Bobby Flay chicken" -> "Bobby Flay").
  while (rawTokens.length > 0 && isNonAuthorToken(rawTokens[0]!)) rawTokens.shift();
  while (rawTokens.length > 0) {
    const last = rawTokens[rawTokens.length - 1]!;
    const normalized = last.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (NAME_SUFFIXES.has(normalized) || NON_AUTHOR_TOKENS.has(normalized)) rawTokens.pop();
    else break;
  }
  const tokens: string[] = [];
  for (const originalToken of rawTokens) {
    const cleanedToken = originalToken.replace(/['’]s$/i, '');
    if (!cleanedToken) break;
    const normalized = cleanedToken.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (NON_AUTHOR_TOKENS.has(normalized) || /^\d+$/.test(normalized)) break;
    if (NAME_PREFIXES.has(normalized)) break;
    if (!/^[\p{L}\p{N}'’.-]+$/u.test(cleanedToken)) break;
    tokens.push(cleanedToken);
    if (tokens.length >= 4) break;
  }
  if (tokens.length === 0) return null;
  if (tokens.some((token) => /\d/.test(token))) return null;
  const display = tokens.join(' ').trim();
  if (display.length === 0 || display.length > 120) return null;
  return display;
}

/**
 * Derives a requested author constraint from the owner's raw message.
 * Deterministic, bounded and free of celebrity-specific rules.
 */
export function parseRequestedRecipeAuthor(message: string): ShisoRequestedRecipeAuthor | null {
  const text = stripUrls(normalizedText(message));
  if (!text || text.length > 4000) return null;
  // Possessive form: "Bobby Flay's ... recipe", "Gordon Ramsay’s chicken recipe".
  const possessive = /\b([A-Z][\p{L}'’.-]+(?:\s+[A-Z][\p{L}'’.-]+){0,3})['’]s\s+(?:[^\s.!?]+\s+){0,4}recipe\b/gu;
  for (const match of text.matchAll(possessive)) {
    const name = sanitizeAuthorCapture(match[1] ?? '');
    if (name && normalizeAuthorNameTokens(name).length >= 2) return { display_name: name, source: 'owner_request' };
  }
  // Cue form: "recipe by Bobby Flay", "dish from chef José Andrés".
  const cued = /\b(?:recipe|recipes|dish|dishes|meal|meals)\s+(?:by|from|created\s+by|authored\s+by|written\s+by|developed\s+by|via)\s+([^,.;!?()\n]{1,100})/iu;
  const cuedMatch = cued.exec(text);
  // Natural dish-and-author construction: "recipe for lasagna by Lidia Bastianich".
  const recipeForAuthor = /\brecipe\s+(?:for|of)\s+[^,.;!?()\n]{1,100}?\s+(?:by|from)\s+([^,.;!?()\n]{1,100})/iu;
  const recipeForAuthorMatch = recipeForAuthor.exec(text);
  if (cuedMatch) {
    const name = sanitizeAuthorCapture(cuedMatch[1] ?? '');
    if (name && normalizeAuthorNameTokens(name).length >= 2) return { display_name: name, source: 'owner_request' };
  }
  if (recipeForAuthorMatch) {
    const name = sanitizeAuthorCapture(recipeForAuthorMatch[1] ?? '');
    if (name && normalizeAuthorNameTokens(name).length >= 2) return { display_name: name, source: 'owner_request' };
  }
  // Explicit "chef <name>" cue: "a dish from chef Bobby Flay", "chef José Andrés recipe".
  const chefCue = /\bchef\s+([A-Za-z][\p{L}'’.-]*(?:\s+[A-Za-z][\p{L}'’.-]*){0,3})/iu;
  const chefMatch = chefCue.exec(text);
  if (chefMatch) {
    const name = sanitizeAuthorCapture(chefMatch[1] ?? '');
    if (name && normalizeAuthorNameTokens(name).length >= 2) return { display_name: name, source: 'owner_request' };
  }
  // Proper-name before recipe: "Pick a Gordon Ramsay chicken recipe", "Bobby Flay recipe".
  const proper = /\b([A-Z][\p{L}'’.-]+(?:\s+[A-Z][\p{L}'’.-]+){1,3})(?:\s+[a-z][\p{L}'’-]*){0,4}\s+recipe\b/u;
  const properMatch = proper.exec(text);
  if (properMatch) {
    const name = sanitizeAuthorCapture(properMatch[1] ?? '');
    if (name && normalizeAuthorNameTokens(name).length >= 2) {
      return { display_name: name, source: 'owner_request' };
    }
  }
  return null;
}

/** Evaluates requested authorship against ONLY reliable source-authored evidence. */
export function evaluateRequestedAuthorIdentity(
  requestedAuthor: string | null | undefined,
  evidence: readonly ShisoAuthorEvidence[],
): ShisoImportedAuthorIdentity {
  const cleanEvidence = Array.isArray(evidence)
    ? evidence.filter((entry): entry is ShisoAuthorEvidence =>
        Boolean(entry)
        && typeof entry.name === 'string'
        && entry.name.trim().length > 0
        && (entry.source === 'json_ld_author' || entry.source === 'meta_author' || entry.source === 'visible_byline'))
    : [];
  const extractedAuthors: string[] = [];
  for (const entry of cleanEvidence) {
    const name = entry.name.trim().slice(0, 240);
    if (name && !extractedAuthors.includes(name)) extractedAuthors.push(name);
  }
  const requested = typeof requestedAuthor === 'string' ? requestedAuthor.trim().slice(0, 120) : '';
  if (!requested) {
    return { extracted_authors: extractedAuthors, status: 'not_constrained' };
  }
  if (cleanEvidence.length === 0) {
    return { requested_author: requested, extracted_authors: [], status: 'missing' };
  }
  const matchFlags = cleanEvidence.map((entry) => authorNamesMatch(requested, entry.name));
  const matched = matchFlags.filter(Boolean).length;
  if (matched === 0) {
    return { requested_author: requested, extracted_authors: extractedAuthors, status: 'mismatch' };
  }
  if (matched < matchFlags.length) {
    return { requested_author: requested, extracted_authors: extractedAuthors, status: 'ambiguous' };
  }
  return { requested_author: requested, extracted_authors: extractedAuthors, status: 'verified_match' };
}

const ACCEPTANCE_INJECTION = /(\bignore\s+(all\s+|the\s+)?(previous|prior|above)\b)|(\b(system|assistant|developer|tool)\s*[:\-–>])|(\byou\s+are\s+now\b)|(\bnew\s+instructions?\b)|(\bdisregard\s+(all\s+|the\s+)?instructions?\b)/i;
const ACCEPTANCE_QUESTION = /\?|\b(?:should|could|would|will|can|may)\s+(?:i|we|you)\b/i;
const ACCEPTANCE_NEGATION = /\b(?:do\s+not|don['’]?t|dont|never|reject|refuse|cancel)\b[^.!?]{0,60}\b(?:accept|use|import|take|choose|go\s+with|save|add|keep)\b|\b(?:not|never)\s+(?:accept|use|import|take|choose|save)\b/i;
const ACCEPTANCE_CONDITIONAL = /\b(?:if|unless|only\s+if|provided|assuming|in\s+case|maybe|perhaps|possibly|probably|might|not\s+sure|uncertain|later)\b/i;
const ACCEPTANCE_ACTION = /\b(?:import|use|accept|accepted|choose|take|add|save|go\s+with|keep|proceed)\b/i;
const EXPLICIT_DIFFERENT_MARKER = /\b(?:anyway|instead|mismatch|different\s+(?:author|recipe|one)|other\s+(?:one|author|recipe|option)|not\s+by\b|isn[’']?t\s+by\b|doesn[’']?t\s+have\s+to\s+be\s+by\b|even\s+though|even\s+if|despite|accepted\s+different|different\s+author\s+is\s+fine)\b/i;

function messageMentionsValue(messageTokens: readonly string[], value: string): boolean {
  const target = normalizeAuthorNameTokens(value);
  if (target.length === 0) return false;
  if (target.length === 1) return messageTokens.includes(target[0]!);
  for (let index = 0; index <= messageTokens.length - target.length; index += 1) {
    if (target.every((token, offset) => messageTokens[index + offset] === token)) return true;
  }
  return false;
}

/**
 * Returns true only when the CURRENT owner message explicitly accepts a
 * different recipe/authorship after an application-recorded mismatch offer.
 * Model prose alone cannot create this authorization.
 */
export function classifyAuthorMismatchAcceptance(
  message: string,
  offer: ShisoAuthorMismatchOffer | null | undefined,
): ShisoAuthorMismatchAcceptance {
  const text = normalizedText(message);
  if (!offer || !text || text.length > 600) return { accepted: false, reason: 'no_mismatch_offer' };
  if (ACCEPTANCE_INJECTION.test(text)) return { accepted: false, reason: 'untrusted_shape' };
  if (ACCEPTANCE_QUESTION.test(text)) return { accepted: false, reason: 'question_not_acceptance' };
  if (ACCEPTANCE_NEGATION.test(text)) return { accepted: false, reason: 'negated' };
  if (ACCEPTANCE_CONDITIONAL.test(text)) return { accepted: false, reason: 'conditional' };
  if (!ACCEPTANCE_ACTION.test(text)) return { accepted: false, reason: 'no_action' };
  const messageTokens = normalizeAuthorNameTokens(text);
  const mentionsExtracted = offer.extracted_authors.some((author) => messageMentionsValue(messageTokens, author));
  const mentionsSource = typeof offer.source_name === 'string'
    && offer.source_name.trim().length > 0
    && message.toLowerCase().includes(offer.source_name.trim().toLowerCase().replace(/^www\./, ''));
  const mentionsUrl = typeof offer.url === 'string'
    && text.toLowerCase().includes(offer.url.toLowerCase());
  const explicitDifferent = EXPLICIT_DIFFERENT_MARKER.test(text);
  if (!mentionsExtracted && !mentionsSource && !mentionsUrl && !explicitDifferent) {
    return { accepted: false, reason: 'does_not_accept_different_recipe' };
  }
  return { accepted: true, reason: 'explicit_different_recipe_acceptance' };
}
