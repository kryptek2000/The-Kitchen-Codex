/**
 * The Kitchen Codex — browser transport for bounded recipe discovery (KCI-01).
 *
 * The server owns provider selection, the provider web-research turn and
 * citation validation. This module re-validates every returned field and URL
 * before a candidate reaches SHISO. Discovery returns search LEADS only: it is
 * not page verification, extraction, import or Vault persistence.
 */

import type { NetworkAdapter, NetworkRequestOptions } from './adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from './aiSelection';
import type {
  ShisoRecipeDiscoveryCandidate,
  ShisoRecipeDiscoveryOutcome,
  ShisoRecipeDiscoveryResult,
} from '../core/shiso/protocol';

export const RECIPE_DISCOVERY_ENDPOINT = '/api/shiso/recipe-discovery';
export const RECIPE_DISCOVERY_VERSION = 'shiso_recipe_discovery_v1' as const;

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_CANDIDATES = 5;

function bounded(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return undefined;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed;
}

function httpsUrl(value: unknown): string | undefined {
  const raw = bounded(value, 2048);
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined;
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function readStringList(value: unknown, maxItems: number, maxChars: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const out: string[] = [];
  for (const entry of value) {
    const text = bounded(entry, maxChars);
    if (!text) return null;
    out.push(text);
  }
  return out;
}

function readCandidate(raw: unknown): ShisoRecipeDiscoveryCandidate | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (Object.keys(row).some((key) => ![
    'candidate_id', 'url', 'title', 'source_name', 'selection_note', 'verification',
  ].includes(key))) return null;
  const candidateId = bounded(row['candidate_id'], 200);
  const url = httpsUrl(row['url']);
  const title = bounded(row['title'], 200);
  const sourceName = bounded(row['source_name'], 160);
  const selectionNote = row['selection_note'] === undefined
    ? undefined
    : bounded(row['selection_note'], 240);
  if (!candidateId || !url || !title || !sourceName) return null;
  if (row['selection_note'] !== undefined && selectionNote === undefined) return null;
  if (!/^recipe-candidate-[a-f0-9]{24}$/.test(candidateId)) return null;
  if (row['verification'] !== 'provider_search_candidate') return null;
  return {
    candidate_id: candidateId,
    url,
    title,
    source_name: sourceName,
    ...(selectionNote ? { selection_note: selectionNote } : {}),
    verification: 'provider_search_candidate',
  };
}

function readOutcome(
  data: Record<string, unknown>,
  expectedQuery: string,
  expectedRequestedAuthor?: string,
): ShisoRecipeDiscoveryOutcome | null {
  if (data['request_version'] !== RECIPE_DISCOVERY_VERSION) return null;
  const query = bounded(data['query'], 500);
  if (!query || query !== expectedQuery) return null;
  const echoedAuthor = data['requested_author'] === undefined
    ? undefined
    : bounded(data['requested_author'], 120);
  if (expectedRequestedAuthor !== undefined) {
    if (echoedAuthor !== expectedRequestedAuthor) return null;
  } else if (data['requested_author'] !== undefined) {
    return null;
  }
  if (!Array.isArray(data['candidates'])) return null;
  if (data['candidates'].length === 0 || data['candidates'].length > MAX_CANDIDATES) return null;
  const candidates: ShisoRecipeDiscoveryCandidate[] = [];
  const ids = new Set<string>();
  const urls = new Set<string>();
  for (const entry of data['candidates']) {
    const candidate = readCandidate(entry);
    if (!candidate || ids.has(candidate.candidate_id) || urls.has(candidate.url)) return null;
    ids.add(candidate.candidate_id);
    urls.add(candidate.url);
    candidates.push(candidate);
  }
  const queries = readStringList(data['queries'], 8, 300);
  const limitations = readStringList(data['limitations'], 8, 500);
  if (queries === null || limitations === null) return null;
  if (typeof data['partial'] !== 'boolean' || typeof data['cancelled'] !== 'boolean') return null;
  if (data['search_attempted'] !== true || data['ai_attempted'] !== true) return null;
  const routeRaw = data['discovery_route'];
  if (typeof routeRaw !== 'object' || routeRaw === null || Array.isArray(routeRaw)) return null;
  const route = routeRaw as Record<string, unknown>;
  const provider = bounded(route['provider'], 80);
  const model = bounded(route['model'], 160);
  if (!provider || !model) return null;
  return {
    request_version: RECIPE_DISCOVERY_VERSION,
    query,
    candidates,
    queries,
    limitations,
    partial: data['partial'],
    cancelled: data['cancelled'],
    search_attempted: true,
    ai_attempted: true,
    ...(echoedAuthor !== undefined ? { requested_author: echoedAuthor } : {}),
    discovery_route: { provider, model },
  };
}

function failureMessage(code: string, serverMessage: string | undefined): string {
  if (serverMessage) return serverMessage;
  switch (code) {
    case 'WEB_RESEARCH_UNAVAILABLE':
      return 'The selected AI provider does not support provider-backed web research, which recipe discovery requires. Choose a research-capable provider or paste the recipe URL directly. No search or recipe import was performed.';
    case 'NO_RECIPE_CANDIDATES':
      return 'No genuine recipe page matching that request was found. No candidate was imported.';
    case 'INVALID_RECIPE_DISCOVERY_REQUEST':
      return 'Invalid recipe discovery request.';
    default:
      return 'Recipe discovery is unavailable right now. No candidate was imported.';
  }
}

export async function requestRecipeDiscovery(args: {
  readonly network: NetworkAdapter;
  readonly query: string;
  readonly maxResults?: number;
  readonly requestedAuthor?: string;
  readonly signal?: AbortSignal;
}): Promise<ShisoRecipeDiscoveryResult> {
  const query = bounded(args.query, 500);
  if (!query) {
    return { ok: false, code: 'invalid_request', message: 'A recipe discovery query is required.' };
  }
  let requestedAuthor: string | undefined;
  if (args.requestedAuthor !== undefined) {
    requestedAuthor = bounded(args.requestedAuthor, 120);
    if (!requestedAuthor) {
      return { ok: false, code: 'invalid_request', message: 'The requested author constraint is invalid.' };
    }
  }
  let maxResults: number | undefined;
  if (args.maxResults !== undefined) {
    if (!Number.isInteger(args.maxResults) || args.maxResults < 1 || args.maxResults > MAX_CANDIDATES) {
      return { ok: false, code: 'invalid_request', message: 'Recipe discovery requested an invalid result limit.' };
    }
    maxResults = args.maxResults;
  }
  if (args.signal?.aborted) {
    return { ok: false, code: 'cancelled', message: 'Recipe discovery was cancelled.', query };
  }
  let response;
  try {
    const options: NetworkRequestOptions = await buildAiSelectionRequestOptions(
      args.signal !== undefined ? { signal: args.signal } : undefined,
    );
    response = await args.network.post<Record<string, unknown>>(
      RECIPE_DISCOVERY_ENDPOINT,
      {
        request_version: RECIPE_DISCOVERY_VERSION,
        query,
        ...(maxResults !== undefined ? { max_results: maxResults } : {}),
        ...(requestedAuthor !== undefined ? { requested_author: requestedAuthor } : {}),
      },
      options,
    );
  } catch {
    if (args.signal?.aborted) {
      return { ok: false, code: 'cancelled', message: 'Recipe discovery was cancelled.', query };
    }
    return {
      ok: false,
      code: 'discovery_unavailable',
      message: 'The recipe discovery service could not be reached. No candidate was imported.',
      query,
    };
  }
  if (args.signal?.aborted) {
    return { ok: false, code: 'cancelled', message: 'Recipe discovery was cancelled.', query };
  }
  if (!response || response.ok !== true || response.data?.['ok'] !== true) {
    const rawCode = typeof response?.data?.['code'] === 'string' ? response.data['code'] : '';
    const mapped = rawCode === 'WEB_RESEARCH_UNAVAILABLE'
      ? 'web_unavailable'
      : rawCode === 'NO_RECIPE_CANDIDATES'
        ? 'no_candidates'
        : rawCode === 'INVALID_RECIPE_DISCOVERY_REQUEST'
          ? 'invalid_request'
          : rawCode === 'RECIPE_DISCOVERY_CANCELLED'
            ? 'cancelled'
            : 'discovery_unavailable';
    return {
      ok: false,
      code: mapped,
      message: failureMessage(rawCode, bounded(response?.data?.['message'], 600)),
      query,
    };
  }
  let rawBytes: string;
  try {
    rawBytes = JSON.stringify(response.data);
  } catch {
    return { ok: false, code: 'invalid_response', message: 'The recipe discovery response was not serializable.', query };
  }
  if (rawBytes.length > MAX_RESPONSE_BYTES) {
    return { ok: false, code: 'invalid_response', message: 'The recipe discovery response was too large to use.', query };
  }
  const outcome = readOutcome(response.data, query, requestedAuthor);
  if (!outcome) {
    return { ok: false, code: 'invalid_response', message: 'The recipe discovery response did not match the bounded candidate contract.', query };
  }
  return { ok: true, ...outcome };
}
