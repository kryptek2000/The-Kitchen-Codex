/**
 * The Kitchen Codex — browser transport for bounded culinary research (ACI-04).
 *
 * The server owns provider selection, the research turn, SSRF-safe retrieval and
 * quote verification. This module re-validates every returned field and URL
 * before the observation reaches SHISO. It is READ-ONLY: no Vault, recipe,
 * nutrition, save or execution authority crosses this boundary.
 */

import type { NetworkAdapter, NetworkRequestOptions } from './adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from './aiSelection';
import type {
  ShisoCulinaryResearchOutcome,
  ShisoCulinaryResearchResult,
  ShisoResearchFinding,
} from '../core/shiso/protocol';

export const CULINARY_RESEARCH_ENDPOINT = '/api/shiso/research';
export const CULINARY_RESEARCH_VERSION = 'shiso_culinary_research_v1' as const;

const MAX_RESPONSE_BYTES = 96 * 1024;

function bounded(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return undefined;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed;
}

function httpsUrl(value: unknown): string | undefined {
  const raw = bounded(value, 2000);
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

function stringList(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => bounded(entry, maxChars))
    .filter((entry): entry is string => entry !== undefined)
    .slice(0, maxItems);
}

function readFinding(raw: unknown): ShisoResearchFinding | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const claim = bounded(row['claim'], 700);
  const sourceTitle = bounded(row['source_title'], 300);
  const sourceUrl = httpsUrl(row['source_url']);
  const quote = bounded(row['quote'], 900);
  const applicability = bounded(row['applicability'], 400);
  const confidence = row['confidence'];
  const kind = row['kind'];
  const safetyBasis = row['safety_basis'];
  if (!claim || !sourceTitle || !sourceUrl || !quote || !applicability) return null;
  if (quote.length < 24) return null;
  if (confidence !== 'low' && confidence !== 'medium' && confidence !== 'high') return null;
  if (kind !== 'culinary' && kind !== 'food_science' && kind !== 'safety' && kind !== 'product' && kind !== 'tradition') return null;
  if (
    safetyBasis !== 'authoritative_guidance'
    && safetyBasis !== 'general_practice'
    && safetyBasis !== 'uncertain'
    && safetyBasis !== 'not_applicable'
  ) return null;
  if (row['verification'] !== 'inspected_source') return null;
  return {
    claim,
    source_title: sourceTitle,
    source_url: sourceUrl,
    quote,
    applicability,
    confidence,
    kind,
    safety_basis: safetyBasis,
    verification: 'inspected_source',
  };
}

function readStringArray(value: unknown, maxItems: number, maxChars: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const out: string[] = [];
  for (const entry of value) {
    const text = bounded(entry, maxChars);
    if (!text) return null;
    out.push(text);
  }
  return out;
}

function readOutcome(data: Record<string, unknown>, expectedQuestion: string): ShisoCulinaryResearchOutcome | null {
  if (data['request_version'] !== CULINARY_RESEARCH_VERSION) return null;
  const question = bounded(data['question'], 800);
  if (!question || question !== expectedQuestion) return null;
  if (!Array.isArray(data['findings']) || data['findings'].length === 0 || data['findings'].length > 8) return null;
  const findings: ShisoResearchFinding[] = [];
  for (const entry of data['findings']) {
    const finding = readFinding(entry);
    if (!finding) return null;
    findings.push(finding);
  }
  const rawSources = data['sources'];
  if (!Array.isArray(rawSources) || rawSources.length === 0 || rawSources.length > 5) return null;
  const sources: Array<{ title: string; url: string }> = [];
  const sourceUrls = new Set<string>();
  for (const entry of rawSources) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
    const row = entry as Record<string, unknown>;
    const title = bounded(row['title'], 300);
    const url = httpsUrl(row['url']);
    if (!title || !url || sourceUrls.has(url)) return null;
    sourceUrls.add(url);
    sources.push({ title, url });
  }
  // A finding must point at a source the application actually inspected.
  for (const finding of findings) {
    if (!sourceUrls.has(finding.source_url)) return null;
  }
  const skippedSources: Array<{ url: string; reason: string }> = [];
  if (data['skipped_sources'] !== undefined) {
    const rawSkipped = data['skipped_sources'];
    if (!Array.isArray(rawSkipped) || rawSkipped.length > 5) return null;
    for (const entry of rawSkipped) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
      const row = entry as Record<string, unknown>;
      const url = httpsUrl(row['url']);
      const reason = bounded(row['reason'], 120);
      if (!url || !reason || sourceUrls.has(url)) return null;
      skippedSources.push({ url, reason });
    }
  }
  const guardianRaw = data['guardian'];
  if (typeof guardianRaw !== 'object' || guardianRaw === null || Array.isArray(guardianRaw)) return null;
  const guardian = guardianRaw as Record<string, unknown>;
  const outcome = guardian['outcome'];
  if (outcome !== 'clear' && outcome !== 'caution' && outcome !== 'not_applicable') return null;
  const notes = readStringArray(guardian['notes'], 4, 500);
  if (notes === null) return null;
  const hasSafetyFinding = findings.some((finding) => finding.kind === 'safety');
  if (hasSafetyFinding && !notes.some((note) => /not a certification|certification that the food is safe|never guarantee/i.test(note))) {
    return null;
  }
  const queries = readStringArray(data['queries'], 8, 300);
  const limitations = readStringArray(data['limitations'], 10, 400);
  const unresolvedAspects = readStringArray(data['unresolved_aspects'], 6, 400);
  const conflicts = readStringArray(data['conflicts'], 6, 500);
  if (queries === null || limitations === null || unresolvedAspects === null || conflicts === null) return null;
  if (typeof data['partial'] !== 'boolean' || typeof data['cancelled'] !== 'boolean') return null;
  const routeRaw = data['research_route'];
  if (typeof routeRaw !== 'object' || routeRaw === null || Array.isArray(routeRaw)) return null;
  const route = routeRaw as Record<string, unknown>;
  const provider = bounded(route['provider'], 80);
  const model = bounded(route['model'], 160);
  if (!provider || !model) return null;
  return {
    request_version: CULINARY_RESEARCH_VERSION,
    question,
    findings,
    sources,
    skipped_sources: skippedSources,
    queries,
    guardian: {
      outcome,
      notes,
    },
    limitations,
    unresolved_aspects: unresolvedAspects,
    conflicts,
    partial: data['partial'],
    cancelled: data['cancelled'],
    research_route: { provider, model },
  };
}

export async function requestCulinaryResearch(args: {
  readonly network: NetworkAdapter;
  readonly question: string;
  readonly aspects?: readonly string[];
  readonly context?: string;
  readonly signal?: AbortSignal;
}): Promise<ShisoCulinaryResearchResult> {
  const question = bounded(args.question, 800);
  if (!question) {
    return { ok: false, code: 'INVALID_CULINARY_RESEARCH_REQUEST', message: 'A research question is required.', question: '' };
  }
  const aspects = (args.aspects ?? [])
    .map((aspect) => bounded(aspect, 200))
    .filter((aspect): aspect is string => aspect !== undefined)
    .slice(0, 3);
  const context = bounded(args.context ?? '', 600);
  let response;
  try {
    const options: NetworkRequestOptions = await buildAiSelectionRequestOptions(
      args.signal !== undefined ? { signal: args.signal } : undefined,
    );
    response = await args.network.post<Record<string, unknown>>(
      CULINARY_RESEARCH_ENDPOINT,
      {
        request_version: CULINARY_RESEARCH_VERSION,
        question,
        ...(aspects.length > 0 ? { aspects } : {}),
        ...(context !== undefined && context.length > 0 ? { context } : {}),
      },
      options,
    );
  } catch {
    return {
      ok: false,
      code: 'CULINARY_RESEARCH_UNAVAILABLE',
      message: 'The research service could not be reached. Answer from your own culinary knowledge and say that external verification was unavailable.',
      question,
    };
  }
  if (!response || response.ok !== true || response.data?.['ok'] !== true) {
    const code = typeof response?.data?.['code'] === 'string' ? response.data['code'] : 'CULINARY_RESEARCH_UNAVAILABLE';
    const fallback = code === 'WEB_RESEARCH_UNAVAILABLE'
      ? 'The selected AI provider does not support bounded culinary research.'
      : code === 'NO_SUPPORTED_RESEARCH_EVIDENCE'
        ? 'The search returned sources, but no claim could be verified against the retrieved text.'
        : 'Culinary research is unavailable right now.';
    const message = bounded(response?.data?.['message'], 600) ?? fallback;
    return { ok: false, code, message, question };
  }
  let rawBytes: string;
  try {
    rawBytes = JSON.stringify(response.data);
  } catch {
    return { ok: false, code: 'INVALID_CULINARY_RESEARCH_RESPONSE', message: 'The research response was not serializable.', question };
  }
  if (rawBytes.length > MAX_RESPONSE_BYTES) {
    return { ok: false, code: 'INVALID_CULINARY_RESEARCH_RESPONSE', message: 'The research response was too large to use.', question };
  }
  const outcome = readOutcome(response.data, question);
  if (!outcome) {
    return { ok: false, code: 'INVALID_CULINARY_RESEARCH_RESPONSE', message: 'The research response did not match the evidence contract.', question };
  }
  return { ok: true, ...outcome };
}
