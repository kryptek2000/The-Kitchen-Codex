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

export const RECIPE_DISCOVERY_PROGRESS_VERSION = 'shiso_recipe_discovery_progress_v2' as const;
const RECIPE_DISCOVERY_PROGRESS_VERSION_V1 = 'shiso_recipe_discovery_progress_v1' as const;
/** One bounded refined-discovery round beyond the initial provider search. */
export const RECIPE_DISCOVERY_MAX_REFINED_DISCOVERY_ROUNDS = 1;
export const RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES = 1 + RECIPE_DISCOVERY_MAX_REFINED_DISCOVERY_ROUNDS;
export const RECIPE_DISCOVERY_MAX_TRACKED_CANDIDATES =
  SHISO_LIMITS.maxRecipeDiscoveryResults * RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES;
export const RECIPE_DISCOVERY_MAX_ATTEMPTS = RECIPE_DISCOVERY_MAX_TRACKED_CANDIDATES;

export type ShisoRecipeDiscoveryAttemptOutcome =
  | 'imported'
  | 'incomplete_extraction'
  | 'author_mismatch'
  | 'author_unverified'
  | 'source_blocked'
  | 'source_unavailable'
  | 'unsupported_page'
  | 'provider_failure'
  | 'import_failed';

const ATTEMPT_OUTCOMES: ReadonlySet<string> = new Set([
  'imported',
  'incomplete_extraction',
  'author_mismatch',
  'author_unverified',
  'source_blocked',
  'source_unavailable',
  'unsupported_page',
  'provider_failure',
  'import_failed',
]);

export interface ShisoRecipeDiscoveryAttempt {
  readonly candidate_id: string;
  readonly url: string;
  readonly source_name: string;
  readonly outcome: ShisoRecipeDiscoveryAttemptOutcome;
  readonly code?: string;
  readonly message?: string;
}

export interface ShisoRecipeDiscoveryProgress {
  readonly version: typeof RECIPE_DISCOVERY_PROGRESS_VERSION;
  /** Discovery has completed in this objective and produced these leads. */
  readonly discovered: boolean;
  /** Bounded provider-cited leads retained for import/retry. */
  readonly candidates: readonly ShisoRecipeDiscoveryCandidate[];
  /** The import step completed and populated the unsaved working recipe. */
  readonly imported: boolean;
  readonly imported_working_recipe_id?: string;
  /** A canonical Vault save receipt was confirmed for this objective. */
  readonly saved: boolean;
  /** Present only when a preserved (manual/direct) import is incomplete. */
  readonly imported_extraction?: 'incomplete';
  /** Persisted candidate attempts and actual outcomes across objective retries. */
  readonly attempts: readonly ShisoRecipeDiscoveryAttempt[];
  /** Bounded discovery queries already executed for this scoped objective. */
  readonly discovery_queries: readonly string[];
  /** Number of refined discovery rounds already executed (bounded). */
  readonly refinement_rounds: number;
}

const EMPTY_PROGRESS: ShisoRecipeDiscoveryProgress = Object.freeze({
  version: RECIPE_DISCOVERY_PROGRESS_VERSION,
  discovered: false,
  candidates: Object.freeze([]),
  imported: false,
  saved: false,
  attempts: Object.freeze([]),
  discovery_queries: Object.freeze([]),
  refinement_rounds: 0,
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

function attemptFromRaw(raw: unknown): ShisoRecipeDiscoveryAttempt | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (Object.keys(row).some((key) => ![
    'candidate_id', 'url', 'source_name', 'outcome', 'code', 'message',
  ].includes(key))) return null;
  const candidateId = typeof row['candidate_id'] === 'string' ? row['candidate_id'].trim() : '';
  const sourceName = typeof row['source_name'] === 'string' ? row['source_name'].trim() : '';
  const outcome = row['outcome'];
  if (
    !candidateId
    || candidateId.length > SHISO_LIMITS.maxRecipeImportCandidateIdChars
    || !/^recipe-candidate-[a-f0-9]{24}$/.test(candidateId)
    || !sourceName
    || sourceName.length > 160
    || typeof outcome !== 'string'
    || !ATTEMPT_OUTCOMES.has(outcome)
  ) return null;
  const urls = typeof row['url'] === 'string' ? row['url'].trim() : '';
  let url: URL;
  try {
    url = new URL(urls);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2048) return null;
  url.hash = '';
  const codeRaw = row['code'];
  const code = typeof codeRaw === 'string' ? codeRaw.trim() : undefined;
  if (codeRaw !== undefined && (!code || code.length > 100 || /[\u0000-\u001f\u007f]/.test(code))) return null;
  const messageRaw = row['message'];
  const message = typeof messageRaw === 'string' ? messageRaw.trim() : undefined;
  if (messageRaw !== undefined && (!message || message.length > 280 || /[\u0000-\u001f\u007f]/.test(message))) return null;
  if (/[\u0000-\u001f\u007f]/.test(`${candidateId}${sourceName}`)) return null;
  return Object.freeze({
    candidate_id: candidateId,
    url: url.href,
    source_name: sourceName,
    outcome: outcome as ShisoRecipeDiscoveryAttemptOutcome,
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
  });
}

/** Validates trusted application-owned workflow progress from an earlier turn. */
export function parseShisoRecipeDiscoveryProgress(
  raw: unknown,
): ShisoRecipeDiscoveryProgress | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const version = row['version'];
  if (version !== RECIPE_DISCOVERY_PROGRESS_VERSION && version !== RECIPE_DISCOVERY_PROGRESS_VERSION_V1) {
    return undefined;
  }
  const v2 = version === RECIPE_DISCOVERY_PROGRESS_VERSION;
  const allowedKeys = v2
    ? [
        'version', 'discovered', 'candidates', 'imported', 'imported_working_recipe_id',
        'saved', 'imported_extraction', 'attempts', 'discovery_queries', 'refinement_rounds',
      ]
    : ['version', 'discovered', 'candidates', 'imported', 'imported_working_recipe_id'];
  if (Object.keys(row).some((key) => !allowedKeys.includes(key))) return undefined;
  if (typeof row['discovered'] !== 'boolean' || typeof row['imported'] !== 'boolean') return undefined;
  const rawCandidates = row['candidates'];
  if (!Array.isArray(rawCandidates) || rawCandidates.length > RECIPE_DISCOVERY_MAX_TRACKED_CANDIDATES) {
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
  if (v2 && row['saved'] !== undefined && typeof row['saved'] !== 'boolean') return undefined;
  let importedExtraction: 'incomplete' | undefined;
  let attempts: ShisoRecipeDiscoveryAttempt[] = [];
  let discoveryQueries: string[] = [];
  let refinementRounds = 0;
  if (v2) {
    if (row['imported_extraction'] !== undefined && row['imported_extraction'] !== 'incomplete') return undefined;
    importedExtraction = row['imported_extraction'] === 'incomplete' ? 'incomplete' : undefined;
    if (!Array.isArray(row['attempts']) || row['attempts'].length > RECIPE_DISCOVERY_MAX_ATTEMPTS) {
      return undefined;
    }
    const attemptIds = new Set<string>();
    const attemptUrls = new Set<string>();
    for (const entry of row['attempts']) {
      const attempt = attemptFromRaw(entry);
      if (!attempt || attemptIds.has(attempt.candidate_id) || attemptUrls.has(attempt.url)) return undefined;
      attemptIds.add(attempt.candidate_id);
      attemptUrls.add(attempt.url);
      attempts.push(attempt);
    }
    if (!Array.isArray(row['discovery_queries']) || row['discovery_queries'].length > RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES) {
      return undefined;
    }
    for (const entry of row['discovery_queries']) {
      if (typeof entry !== 'string') return undefined;
      const query = entry.trim();
      if (!query || query.length > SHISO_LIMITS.maxRecipeDiscoveryQueryChars || /[\u0000-\u001f\u007f]/.test(query)) {
        return undefined;
      }
      if (!discoveryQueries.includes(query)) discoveryQueries.push(query);
    }
    const rawRounds = row['refinement_rounds'];
    if (
      typeof rawRounds !== 'number'
      || !Number.isInteger(rawRounds)
      || rawRounds < 0
      || rawRounds > RECIPE_DISCOVERY_MAX_REFINED_DISCOVERY_ROUNDS
    ) return undefined;
    refinementRounds = rawRounds;
  }
  return Object.freeze({
    version: RECIPE_DISCOVERY_PROGRESS_VERSION,
    discovered: row['discovered'],
    candidates: Object.freeze(candidates),
    imported: row['imported'],
    saved: v2 && row['saved'] === true,
    ...(typeof workingRecipeIdRaw === 'string'
      ? { imported_working_recipe_id: workingRecipeIdRaw.trim() }
      : {}),
    ...(importedExtraction ? { imported_extraction: importedExtraction } : {}),
    attempts: Object.freeze(attempts),
    discovery_queries: Object.freeze(discoveryQueries),
    refinement_rounds: refinementRounds,
  });
}

export function emptyShisoRecipeDiscoveryProgress(): ShisoRecipeDiscoveryProgress {
  return EMPTY_PROGRESS;
}

export function progressAfterDiscovery(
  candidates: readonly ShisoRecipeDiscoveryCandidate[],
  previous?: ShisoRecipeDiscoveryProgress,
  options: { readonly query?: string; readonly refined?: boolean } = {},
): ShisoRecipeDiscoveryProgress {
  const merged: ShisoRecipeDiscoveryCandidate[] = [...(previous?.candidates ?? [])];
  const ids = new Set(merged.map((entry) => entry.candidate_id));
  const urls = new Set(merged.map((entry) => entry.url));
  for (const candidate of candidates) {
    if (ids.has(candidate.candidate_id) || urls.has(candidate.url)) continue;
    if (merged.length >= RECIPE_DISCOVERY_MAX_TRACKED_CANDIDATES) break;
    ids.add(candidate.candidate_id);
    urls.add(candidate.url);
    merged.push(candidate);
  }
  const queries = [...(previous?.discovery_queries ?? [])];
  const query = typeof options.query === 'string' ? options.query.trim() : '';
  if (query && !queries.includes(query) && queries.length < RECIPE_DISCOVERY_MAX_DISCOVERY_QUERIES) {
    queries.push(query.slice(0, SHISO_LIMITS.maxRecipeDiscoveryQueryChars));
  }
  const priorRounds = previous?.refinement_rounds ?? 0;
  const refinementRounds = options.refined === true
    ? Math.min(RECIPE_DISCOVERY_MAX_REFINED_DISCOVERY_ROUNDS, priorRounds + 1)
    : priorRounds;
  return Object.freeze({
    version: RECIPE_DISCOVERY_PROGRESS_VERSION,
    discovered: merged.length > 0 || previous?.discovered === true,
    candidates: Object.freeze(merged),
    imported: previous?.imported === true,
    saved: previous?.saved === true,
    ...(previous?.imported_working_recipe_id
      ? { imported_working_recipe_id: previous.imported_working_recipe_id }
      : {}),
    ...(previous?.imported_extraction === 'incomplete' ? { imported_extraction: 'incomplete' as const } : {}),
    attempts: Object.freeze([...(previous?.attempts ?? [])]),
    discovery_queries: Object.freeze(queries),
    refinement_rounds: refinementRounds,
  });
}

export function progressAfterAttempt(
  attempt: ShisoRecipeDiscoveryAttempt,
  previous: ShisoRecipeDiscoveryProgress,
): ShisoRecipeDiscoveryProgress {
  const normalized = attemptFromRaw(attempt);
  if (!normalized) return previous;
  const attempts = previous.attempts.filter((entry) =>
    entry.candidate_id !== normalized.candidate_id && entry.url !== normalized.url);
  attempts.push(normalized);
  while (attempts.length > RECIPE_DISCOVERY_MAX_ATTEMPTS) attempts.shift();
  return Object.freeze({
    ...previous,
    attempts: Object.freeze(attempts),
  });
}

export function progressAfterImport(
  workingRecipeId: string,
  previous: ShisoRecipeDiscoveryProgress,
  options: { readonly extraction?: 'complete' | 'incomplete' } = {},
): ShisoRecipeDiscoveryProgress {
  const { imported_extraction: _previousExtraction, ...rest } = previous;
  return Object.freeze({
    ...rest,
    imported: true,
    saved: false,
    imported_working_recipe_id: workingRecipeId,
    ...(options.extraction === 'incomplete' ? { imported_extraction: 'incomplete' as const } : {}),
  });
}

export function progressAfterSave(
  previous: ShisoRecipeDiscoveryProgress,
): ShisoRecipeDiscoveryProgress {
  return Object.freeze({
    ...previous,
    saved: true,
  });
}

/** True only for a transient extraction-provider failure that may be retried. */
export function isRetryableRecipeDiscoveryAttemptOutcome(
  outcome: ShisoRecipeDiscoveryAttemptOutcome,
): boolean {
  return outcome === 'provider_failure';
}

export function rejectedRecipeDiscoverySourceNames(
  progress: ShisoRecipeDiscoveryProgress,
): string[] {
  const sources: string[] = [];
  for (const attempt of progress.attempts) {
    if (attempt.outcome === 'imported' || isRetryableRecipeDiscoveryAttemptOutcome(attempt.outcome)) continue;
    const source = attempt.source_name.trim().toLowerCase().replace(/^www\./, '');
    if (!source || sources.includes(source)) continue;
    if (!/^[a-z0-9.-]{1,120}$/.test(source)) continue;
    sources.push(source);
  }
  return sources;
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
  // Publisher-aware discovery: nudge the provider toward the chef's official
  // site and legitimate alternative publishers without dropping the author or
  // dish constraints.
  if (author && !/official\s+website/i.test(text) && text.length <= 470) text = `${text} official website`;
  return text.slice(0, SHISO_LIMITS.maxRecipeDiscoveryQueryChars).trim();
}

export function recipeDiscoveryCandidateDomains(
  candidates: readonly ShisoRecipeDiscoveryCandidate[],
): string[] {
  const domains = new Set<string>();
  for (const candidate of candidates) {
    const key = normalizedSourceKey(candidate.source_name || candidate.url);
    if (key) domains.add(key);
  }
  return Array.from(domains);
}

export function isSinglePublisherSaturation(
  candidates: readonly ShisoRecipeDiscoveryCandidate[],
): boolean {
  return candidates.length >= 2 && recipeDiscoveryCandidateDomains(candidates).length <= 1;
}

export function buildPublisherDiverseDiscoveryQuery(
  objective: ShisoRecipeDiscoveryObjective,
  saturatedDomains: readonly string[] = [],
): string {
  const base = buildRecipeDiscoveryQuery(objective);
  const exclusions = saturatedDomains
    .filter(Boolean)
    .slice(0, 3)
    .map((domain) => `-site:${domain}`)
    .join(' ');
  const suffix = exclusions ? ` ${exclusions} other publisher` : ' other publisher';
  const max = SHISO_LIMITS.maxRecipeDiscoveryQueryChars;
  let core = base;
  if (core.length + suffix.length > max) {
    core = core.slice(0, Math.max(1, max - suffix.length)).trim();
  }
  const author = objective.requested_author?.trim();
  if (author && !authorMentioned(core, author)) {
    const room = Math.max(1, max - suffix.length - author.length - 1);
    core = `${core.slice(0, room).trim()} ${author}`.trim();
  }
  let query = `${core}${suffix}`.replace(/\s+/g, ' ').trim();
  if (query.length > max) query = query.slice(0, max).trim();
  if (author && !authorMentioned(query, author)) {
    const tail = ` ${author}`;
    query = `${query.slice(0, Math.max(1, max - tail.length)).trim()}${tail}`.trim();
  }
  return query;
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

function canonicalAttemptUrlKey(url: string): string {
  try {
    const parsed = new URL(url.trim());
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

function normalizedSourceKey(value: string): string {
  return value.trim().toLowerCase().replace(/^www\./, '');
}

/**
 * Builds one bounded refined discovery query when an explicit retry has
 * exhausted the cited candidates. Preserves the requested author and recipe
 * constraint, excludes already-rejected source domains, and stays within the
 * discovery query ceiling.
 */
export function buildRefinedRecipeDiscoveryQuery(
  objective: ShisoRecipeDiscoveryObjective,
  progress: ShisoRecipeDiscoveryProgress,
): string {
  const base = buildRecipeDiscoveryQuery(objective);
  const rejectedSources = rejectedRecipeDiscoverySourceNames(progress).slice(-3);
  const exclusions = rejectedSources.map((source) => `-site:${source}`).join(' ');
  const author = objective.requested_author?.trim();
  const suffix = exclusions ? ` ${exclusions}` : ' different source';
  const max = SHISO_LIMITS.maxRecipeDiscoveryQueryChars;
  let core = base;
  if (core.length + suffix.length > max) {
    core = core.slice(0, Math.max(1, max - suffix.length)).trim();
  }
  if (author && !authorMentioned(core, author)) {
    const authorRoom = Math.max(1, max - suffix.length - author.length - 1);
    core = `${core.slice(0, authorRoom).trim()} ${author}`.trim();
  }
  let query = `${core}${suffix}`.replace(/\s+/g, ' ').trim();
  if (query.length > max) query = query.slice(0, max).trim();
  if (progress.discovery_queries.includes(query)) {
    const alternateSuffix = exclusions ? ` other source ${exclusions}` : ' other source';
    const room = Math.max(1, max - alternateSuffix.length);
    let alternateCore = base.slice(0, room).trim();
    if (author && !authorMentioned(alternateCore, author)) {
      alternateCore = `${author} ${alternateCore}`.trim().slice(0, room).trim();
    }
    query = `${alternateCore}${alternateSuffix}`.replace(/\s+/g, ' ').trim().slice(0, max).trim();
  }
  if (author && !authorMentioned(query, author)) {
    const tail = ` ${author}`;
    query = `${query.slice(0, Math.max(1, max - tail.length)).trim()}${tail}`.trim();
  }
  return query;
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
    readonly attemptedUrls?: ReadonlySet<string>;
    readonly attempts?: readonly ShisoRecipeDiscoveryAttempt[];
    readonly blockedSources?: readonly string[];
  } = {},
): ShisoRecipeDiscoveryCandidate | null {
  const attemptedUrls = new Set<string>();
  for (const url of options.attemptedUrls ?? []) {
    const key = canonicalAttemptUrlKey(url);
    if (key) attemptedUrls.add(key);
  }
  const blockedSourceKeys = new Set((options.blockedSources ?? []).map((source) => normalizedSourceKey(source)).filter(Boolean));
  const baseEligible = candidates.filter((candidate) =>
    !attemptedCandidateIds.has(candidate.candidate_id)
    && !attemptedUrls.has(canonicalAttemptUrlKey(candidate.url))
  );
  let eligible = baseEligible.filter((candidate) =>
    !blockedSourceKeys.has(normalizedSourceKey(candidate.source_name))
  );
  // Never strand the workflow when every remaining candidate comes from a
  // blocked publisher; keep explicit per-candidate attempts possible.
  if (eligible.length === 0 && baseEligible.length > 0) eligible = baseEligible;
  if (eligible.length === 0) return null;
  if (options.attempts === undefined || options.attempts.length === 0) {
    if (options.random === true) {
      const raw = typeof options.randomValue === 'function' ? options.randomValue() : Math.random();
      const bounded = typeof raw === 'number' && Number.isFinite(raw)
        ? Math.min(Math.max(raw, 0), 0.999999999999)
        : 0;
      return eligible[Math.floor(bounded * eligible.length)] ?? eligible[0]!;
    }
    return eligible[0]!;
  }
  // Prefer diverse sources: less-failed and less-attempted source domains first,
  // keeping provider order within equivalent candidates.
  const sourceFailureCounts = new Map<string, number>();
  const sourceAttemptCounts = new Map<string, number>();
  for (const attempt of options.attempts) {
    const key = normalizedSourceKey(attempt.source_name || attempt.url);
    sourceAttemptCounts.set(key, (sourceAttemptCounts.get(key) ?? 0) + 1);
    if (attempt.outcome !== 'imported') {
      sourceFailureCounts.set(key, (sourceFailureCounts.get(key) ?? 0) + 1);
    }
  }
  const scored = eligible.map((candidate) => {
    const key = normalizedSourceKey(candidate.source_name);
    return {
      candidate,
      failures: sourceFailureCounts.get(key) ?? 0,
      attempts: sourceAttemptCounts.get(key) ?? 0,
    };
  });
  const minFailures = Math.min(...scored.map((entry) => entry.failures));
  const failurePool = scored.filter((entry) => entry.failures === minFailures);
  const minAttempts = Math.min(...failurePool.map((entry) => entry.attempts));
  const pool = failurePool.filter((entry) => entry.attempts === minAttempts);
  if (options.random === true) {
    const raw = typeof options.randomValue === 'function' ? options.randomValue() : Math.random();
    const bounded = typeof raw === 'number' && Number.isFinite(raw)
      ? Math.min(Math.max(raw, 0), 0.999999999999)
      : 0;
    return pool[Math.floor(bounded * pool.length)]?.candidate ?? pool[0]!.candidate;
  }
  return pool[0]!.candidate;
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
