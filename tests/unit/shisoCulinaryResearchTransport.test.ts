import { describe, expect, it, vi } from 'vitest';
import { requestCulinaryResearch } from '../../src/application/culinaryResearch';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ShisoCulinaryResearchResult } from '../../src/core/shiso/protocol';

vi.mock('../../src/application/aiSelection', () => ({
  buildAiSelectionRequestOptions: async () => ({}),
}));

function networkWith(data: unknown, ok = true): NetworkAdapter {
  return {
    post: vi.fn(async () => ({ ok, status: ok ? 200 : 503, data })),
    get: vi.fn(),
    request: vi.fn(),
  } as unknown as NetworkAdapter;
}

function validResponse() {
  return {
    ok: true,
    request_version: 'shiso_culinary_research_v1',
    question: 'Is water-bath canning safe?',
    findings: [{
      claim: 'Low-acid soups need pressure canning.',
      source_title: 'NCHFP',
      source_url: 'https://nchfp.uga.edu/how/can',
      quote: 'Vegetable-based soups are usually mixtures of low-acid ingredients and they need to be pressure canned.',
      applicability: 'Directly answers the question.',
      confidence: 'high',
      kind: 'safety',
      safety_basis: 'authoritative_guidance',
      verification: 'inspected_source',
    }],
    sources: [{ title: 'NCHFP', url: 'https://nchfp.uga.edu/how/can' }],
    skipped_sources: [],
    queries: ['canning safety'],
    guardian: { outcome: 'clear', notes: [] },
    limitations: [],
    unresolved_aspects: [],
    conflicts: [],
    partial: false,
    cancelled: false,
    research_route: { provider: 'fixture', model: 'fixture-model' },
  };
}

describe('ACI-04 — browser research transport', () => {
  it('accepts a fully verified source-backed response', async () => {
    const result = await requestCulinaryResearch({
      network: networkWith(validResponse()),
      question: 'Is water-bath canning safe?',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.verification).toBe('inspected_source');
    expect(result.sources[0]?.url).toBe('https://nchfp.uga.edu/how/can');
  });

  it('rejects a search result masquerading as inspected evidence', async () => {
    const response = validResponse();
    response.findings[0]!.verification = 'search_result';
    const result = await requestCulinaryResearch({
      network: networkWith(response),
      question: 'Is water-bath canning safe?',
    });
    expect(result.ok).toBe(false);
    const failed = result as Extract<ShisoCulinaryResearchResult, { ok: false }>;
    expect(failed.code).toBe('INVALID_CULINARY_RESEARCH_RESPONSE');
  });

  it('rejects a non-https source URL', async () => {
    const response = validResponse();
    response.sources[0]!.url = 'http://example.com/insecure';
    const result = await requestCulinaryResearch({
      network: networkWith(response),
      question: 'Is water-bath canning safe?',
    });
    expect(result.ok).toBe(false);
  });

  it('reports transport unavailability without inventing evidence', async () => {
    const result = await requestCulinaryResearch({
      network: {
        post: vi.fn(async () => { throw new Error('offline'); }),
        get: vi.fn(),
        request: vi.fn(),
      } as unknown as NetworkAdapter,
      question: 'What is epazote?',
    });
    expect(result.ok).toBe(false);
    const failed = result as Extract<ShisoCulinaryResearchResult, { ok: false }>;
    expect(failed.code).toBe('CULINARY_RESEARCH_UNAVAILABLE');
    expect(failed.message).toMatch(/own culinary knowledge/i);
  });

  it('requires a bounded question', async () => {
    const result = await requestCulinaryResearch({
      network: networkWith(validResponse()),
      question: '   ',
    });
    expect(result.ok).toBe(false);
    const failed = result as Extract<ShisoCulinaryResearchResult, { ok: false }>;
    expect(failed.code).toBe('INVALID_CULINARY_RESEARCH_REQUEST');
  });
});
