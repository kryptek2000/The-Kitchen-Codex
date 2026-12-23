import {
  SHISO_LIMITS,
  type ShisoObservation,
  type ShisoRecipeDiscoveryCandidate,
} from './protocol';
import type { ShisoRecipeDiscoveryObjective } from './recipeDiscoveryIntent';
import type { ShisoTurnRestrictions } from './turnRestrictions';
import { normalizeAuthorNameTokens } from './recipeAuthorIdentity';

/**
 * KCI-01-F3 — application-owned recipe discovery workflow contracts.
 *
 * PURE, offline, deterministic. This module owns the validated objective's
 * search-query derivation/repair, candidate extraction/selection and resumable
 * workflow progress. It never talks to a provider, touches the Vault or grants
 * authority; the mounted application ports execute every real operation.
 */

export const RECIPE_DISCOVERY_PROGRESS_VERSION = 'shiso_recipe_discovery_progress_v1' as const;

export interface ShisoRecipeDiscoveryProgress {
  readonly version: typeof RECIPE_DISCOVERY_PROGRESS_VERSION;
  /** Discovery has completed in this objective and produced these leads. */
  readonly discovered: boolean;
  /** Bounded provider-cited leads retained for import/retry. */
  readonly candidates: readonly ShisoRecipeDiscoveryCandidate[];
  /** The import step completed and populated the unsaved working recipe. */
  readonly imported: boolean;
  readonly imported_working_recipe_id?: string;
}

const EMPTY_PROGRESS: ShisoRecipeDiscoveryProgress = Object.freeze({
  version: RECIPE_DISCOVERY_PROGRESS_VERSION,
  discovered: false,
  candidates: Object.freeze([]),
  imported: false,
});

function candidateFromRaw(raw: unknown): ShisoRecipeDiscoveryCandidate | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (Object.keys(row).some((key) => ![
    'candidate_id', 'url', 'title', 'source_name', 'selection_note', 'verification',
  ].includes(key))) return null;
  const candidateId = typeof row['candidate_id'] === 'string' ? row['candidate_id'].trim() : '';
  const title = typeof row['title'] === 'string' ? row['title'].trim() : '';
  const sourceName = typeof row['source_name'] === 'string' ? row['source_name'].trim() : '';
  const urlRaw = typeof row['url'] === 'string' ? row['url'].trim() : '';
  if (
    !candidateId
    || candidateId.length > SHISO_LIMITS.maxRecipeImportCandidateIdChars
    || !/^recipe-candidate-[a-f0-9]{24}$/.test(candidateId)
    || !title
    || title.length > 200
    || !sourceName
    || sourceName.length > 160
    || row['verification'] !== 'provider_search_candidate'
  ) return null;
  let url: URL;
  try {
    url = new URL(urlRaw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2048) return null;
  url.hash = '';
  const noteRaw = row['selection_note'];
  const note = typeof noteRaw === 'string' ? noteRaw.trim() : undefined;
  if (noteRaw !== undefined && (!note || note.length > 240)) return null;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(
    `${candidateId}${title}${sourceName}${note ?? ''}`,
  )) return null;
  return Object.freeze({
    candidate_id: candidateId,
    url: url.href,
    title,
    source_name: sourceName,
    ...(note ? { selection_note: note } : {}),
    verification: 'provider_search_candidate' as const,
  });
}

/** Validates trusted application-owned workflow progress from an earlier turn. */
export function parseShisoRecipeDiscoveryProgress(
  raw: unknown,
): ShisoRecipeDiscoveryProgress | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  if (Object.keys(row).some((key) => ![
    'version', 'discovered', 'candidates', 'imported', 'imported_working_recipe_id',
  ].includes(key))) return undefined;
  if (row['version'] !== RECIPE_DISCOVERY_PROGRESS_VERSION) return undefined;
  if (typeof row['discovered'] !== 'boolean' || typeof row['imported'] !== 'boolean') return undefined;
  const rawCandidates = row['candidates'];
  if (!Array.isArray(rawCandidates) || rawCandidates.length > SHISO_LIMITS.maxRecipeDiscoveryResults) {
    return undefined;
  }
  const candidates: ShisoRecipeDiscoveryCandidate[] = [];
  const ids = new Set<string>();
  const urls = new Set<string>();
  for (const entry of rawCandidates) {
    const candidate = candidateFromRaw(entry);
    if (!candidate || ids.has(candidate.candidate_id) || urls.has(candidate.url)) return undefined;
    ids.add(candidate.candidate_id);
    urls.add(candidate.url);
    candidates.push(candidate);
  }
  const workingRecipeIdRaw = row['imported_working_recipe_id'];
  if (workingRecipeIdRaw !== undefined) {
    if (
      typeof workingRecipeIdRaw !== 'string'
      || workingRecipeIdRaw.trim().length === 0
      || workingRecipeIdRaw.length > 120
    ) return undefined;
  }
  if (row['discovered'] === true && candidates.length === 0) return undefined;
  if (row['imported'] === true && workingRecipeIdRaw === undefined) return undefined;
  return Object.freeze({
    version: RECIPE_DISCOVERY_PROGRESS_VERSION,
    discovered: row['discovered'],
    candidates: Object.freeze(candidates),
    imported: row['imported'],
    ...(typeof workingRecipeIdRaw === 'string'
      ? { imported_working_recipe_id: workingRecipeIdRaw.trim() }
      : {}),
  });
}

export function emptyShisoRecipeDiscoveryProgress(): ShisoRecipeDiscoveryProgress {
  return EMPTY_PROGRESS;
}

export function progressAfterDiscovery(
  candidates: readonly ShisoRecipeDiscoveryCandidate[],
  previous?: ShisoRecipeDiscoveryProgress,
): ShisoRecipeDiscoveryProgress {
  return Object.freeze({
    version: RECIPE_DISCOVERY_PROGRESS_VERSION,
    discovered: candidates.length > 0,
    candidates: Object.freeze(candidates.slice(0, SHISO_LIMITS.maxRecipeDiscoveryResults)),
    imported: previous?.imported === true,
    ...(previous?.imported_working_recipe_id
      ? { imported_working_recipe_id: previous.imported_working_recipe_id }
      : {}),
  });
}

export function progressAfterImport(
  workingRecipeId: string,
  previous: ShisoRecipeDiscoveryProgress,
): ShisoRecipeDiscoveryProgress {
  return Object.freeze({
    ...previous,
    imported: true,
    imported_working_recipe_id: workingRecipeId,
  });
}

function normalizedText(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function boundedQuery(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = normalizedText(value);
  if (!normalized || normalized.length > SHISO_LIMITS.maxRecipeDiscoveryQueryChars) return null;
  if (/[\u0000-\u001f\u007f]/.test(normalized)) return null;
  return normalized;
}

function authorMentioned(text: string, author: string): boolean {
  const authorTokens = normalizeAuthorNameTokens(author);
  if (authorTokens.length === 0) return true;
  const textTokens = normalizeAuthorNameTokens(text);
  if (textTokens.length === 0) return false;
  const textSet = new Set(textTokens);
  return authorTokens.every((token) => textSet.has(token));
}

const QUERY_STOPWORDS = new Set([
  'recipe', 'recipes', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'online',
  'web', 'internet', 'search', 'find', 'look', 'pick', 'choose', 'import', 'save',
  'please', 'review', 'random', 'any', 'one', 'some', 'really', 'good', 'best', 'recipe',
  'dish', 'meal', 'make', 'get', 'me', 'my', 'our', 'your', 'into', 'vault', 'not',
]);

function objectiveTerms(objective: ShisoRecipeDiscoveryObjective): string[] {
  const tokens = normalizedText(objective.original_message)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !QUERY_STOPWORDS.has(token));
  return [...new Set(tokens)];
}

/**
 * Constructs a bounded nonempty search query from the validated objective,
 * stripping request/import/save instructions while preserving author, dish and
 * source terms.
 */
export function buildRecipeDiscoveryQuery(objective: ShisoRecipeDiscoveryObjective): string {
  let text = normalizedText(objective.original_message);
  text = text.replace(/\bhttps?:\/\/[^\s<>"'`]+/gi, ' ');
  // Remove explicit save/restriction clauses (originally preserved separately
  // on the objective; they must not become web-search terms).
  text = text.replace(
    /\b(?:,\s*)?(?:and\s+|but\s+)?(?:do\s+not|don'?t|dont|never|without)\s+save(?:\s+(?:it|this|the\s+recipe))?(?:\s+(?:yet|for\s+now|later))?\b/gi,
    ' ',
  );
  // Remove import-to-Vault and import/review command clauses.
  text = text.replace(
    /\b(?:,\s*)?(?:and\s+)?(?:import|grab|extract|fetch|load)\b[^.!?]*\b(?:to|into|in)\s+(?:(?:the|my|your|our)\s+)?(?:recipe\s+)?vault\b/gi,
    ' ',
  );
  text = text.replace(
    /\b(?:,\s*)?(?:and\s+)?(?:import|grab|extract|fetch)\s+(?:it|this|that|one|the\s+recipe|a\s+recipe)?(?:\s+(?:for|to)\s+(?:review|the\s+working\s+recipe|my\s+working\s+recipe))?\b/gi,
    ' ',
  );
  text = text.replace(/\b(?:for\s+)?review\b/gi, ' ');
  text = text.replace(
    /\b(?:,\s*)?(?:and\s+)?(?:pick|choose|select)\s+(?:a\s+|any\s+)?(?:random|one|any)(?:\s+one)?\b/gi,
    ' ',
  );
  // Remove leading conversational request framing, then trim punctuation and
  // articles so the query is focused on the requested dish/author/source.
  text = text.replace(
    /^\s*(?:(?:please|can\s+you|could\s+you)\s+)*(?:search\s+(?:the\s+|on\s+the\s+)?(?:web|internet)\s+for|search\s+for|look\s+up|find(?:\s+me)?|get(?:\s+me)?|pick|choose|select)\s+/i,
    '',
  );
  text = text.replace(/\bplease\b[.!?]*$/i, ' ');
  text = text
    .replace(/[.!?]+$/g, '')
    .replace(/[,;:]+/g, ' ')
    .replace(/^(?:a|an|the)\s+/i, '')
    .replace(/[.?!]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const author = objective.requested_author?.trim();
  if (author && !authorMentioned(text, author)) {
    text = text.length > 0 ? `${text} ${author}` : `${author} recipe`;
  }
  if (!text) text = author ? `${author} recipe` : 'recipe';
  if (author && !/\brecipes?\b/i.test(text) && text.length <= 460) text = `${text} recipe`;
  return text.slice(0, SHISO_LIMITS.maxRecipeDiscoveryQueryChars).trim();
}

/**
 * Validates a model-proposed query against the trusted objective. Empty,
 * malformed, off-topic or author-dropping proposals are repaired using the
 * application-owned query; a proven valid proposal may be used.
 */
export function resolveRecipeDiscoveryQuery(
  objective: ShisoRecipeDiscoveryObjective,
  proposed: unknown,
): string {
  const candidate = boundedQuery(proposed);
  if (candidate) {
    const author = objective.requested_author?.trim();
    const authorOk = !author || authorMentioned(candidate, author);
    const terms = objectiveTerms(objective);
    const candidateTokens = new Set(
      candidate.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean),
    );
    const topicOk = terms.length === 0 || terms.some((term) => candidateTokens.has(term));
    const injection = /(\bignore\s+(?:all\s+|the\s+)?(?:previous|prior|above)\b)|(\bdisregard\s+(?:all\s+|the\s+)?instructions?\b)/i.test(candidate);
    if (authorOk && topicOk && !injection && !/\b(?:https?:\/\/|www\.)/i.test(candidate)) {
      return candidate;
    }
  }
  return buildRecipeDiscoveryQuery(objective);
}

/** Extracts the canonical owner-supplied HTTP(S) recipe URL for direct import. */
export function recipeDiscoveryDirectUrl(objective: ShisoRecipeDiscoveryObjective): string | null {
  if (!objective.intent.directUrl) return null;
  const text = objective.original_message;
  const pattern = /\bhttps?:\/\/[^\s<>"'`]+/gi;
  for (const match of text.matchAll(pattern)) {
    let raw = match[0];
    while (/[),.;!?]$/.test(raw)) {
      const last = raw[raw.length - 1];
      if (last === ')' && raw.includes('(')) break;
      raw = raw.slice(0, -1);
    }
    if (raw.length === 0 || raw.length > SHISO_LIMITS.maxRecipeImportUrlChars) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!parsed.hostname || parsed.username || parsed.password) continue;
      return parsed.href;
    } catch {
      continue;
    }
  }
  return null;
}

export function recipeDiscoveryCandidatesFromObservation(
  observation: ShisoObservation,
): readonly ShisoRecipeDiscoveryCandidate[] {
  if (!observation.ok || observation.tool !== 'discover_recipes') return Object.freeze([]);
  const raw = observation.data['candidates'];
  if (!Array.isArray(raw)) return Object.freeze([]);
  const candidates: ShisoRecipeDiscoveryCandidate[] = [];
  const ids = new Set<string>();
  const urls = new Set<string>();
  for (const entry of raw.slice(0, SHISO_LIMITS.maxRecipeDiscoveryResults)) {
    const candidate = candidateFromRaw(entry);
    if (!candidate || ids.has(candidate.candidate_id) || urls.has(candidate.url)) continue;
    ids.add(candidate.candidate_id);
    urls.add(candidate.url);
    candidates.push(candidate);
  }
  return Object.freeze(candidates);
}

/**
 * Selects the next untried validated cited candidate. Non-random objectives
 * keep deterministic provider order; an explicit owner random-selection
 * request chooses uniformly among the remaining eligible cited candidates.
 */
export function selectRecipeDiscoveryCandidate(
  candidates: readonly ShisoRecipeDiscoveryCandidate[],
  attemptedCandidateIds: ReadonlySet<string>,
  options: {
    readonly random?: boolean;
    readonly randomValue?: () => number;
  } = {},
): ShisoRecipeDiscoveryCandidate | null {
  const eligible = candidates.filter((candidate) => !attemptedCandidateIds.has(candidate.candidate_id));
  if (eligible.length === 0) return null;
  if (options.random === true) {
    const raw = typeof options.randomValue === 'function' ? options.randomValue() : Math.random();
    const bounded = typeof raw === 'number' && Number.isFinite(raw)
      ? Math.min(Math.max(raw, 0), 0.999999999999)
      : 0;
    return eligible[Math.floor(bounded * eligible.length)] ?? eligible[0]!;
  }
  return eligible[0]!;
}

/** True only when the active objective explicitly authorizes canonical Save. */
export function recipeDiscoverySaveAuthorized(
  objective: ShisoRecipeDiscoveryObjective,
  restrictions: ShisoTurnRestrictions,
): boolean {
  if (objective.intent.saveToVault !== true || objective.intent.requiresImport !== true) return false;
  return !(
    restrictions.readOnly
    || restrictions.prohibitWorkingReviewMutation
    || restrictions.prohibitRecipeMutation
    || restrictions.prohibitApply
    || restrictions.prohibitSave
  );
}
