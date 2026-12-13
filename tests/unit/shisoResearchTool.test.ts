import { describe, expect, it, vi } from 'vitest';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  SHISO_DECISION_SCHEMA,
  SHISO_TOOL_NAMES,
} from '../../src/core/shiso/protocol';
import {
  buildShisoSystemPrompt,
  parseShisoDecision,
  SHISO_RESEARCH_MODULE,
} from '../../server/shiso/conversationTurn';

const finding = {
  claim: 'Low-acid soups need pressure canning.',
  source_title: 'NCHFP',
  source_url: 'https://nchfp.uga.edu/how/can',
  quote: 'Vegetable-based soups are usually mixtures of low-acid ingredients and they need to be pressure canned.',
  applicability: 'Directly answers the water-bath question.',
  confidence: 'high' as const,
  kind: 'safety' as const,
  safety_basis: 'authoritative_guidance' as const,
  verification: 'inspected_source' as const,
};

function context(researchCulinary: ShisoToolContext['researchCulinary']): ShisoToolContext {
  return {
    session: null,
    recipe: null,
    nutrition: null,
    ...(researchCulinary ? { researchCulinary } : {}),
  } as ShisoToolContext;
}

describe('ACI-04 — SHISO research capability integration', () => {
  it('is one closed tool name and exposes only bounded research arguments', () => {
    expect(SHISO_TOOL_NAMES).toContain('research_culinary');
    const schema = JSON.stringify(SHISO_DECISION_SCHEMA);
    expect(schema).toContain('question');
    expect(schema).toContain('aspects');
    expect(schema).toContain('context');
  });

  it('parses and bounds a research request', () => {
    const decision = parseShisoDecision({
      kind: 'tool_request',
      tool: 'research_culinary',
      args: {
        question: '  What is epazote?  ',
        aspects: ['flavor', 'substitutes', 'flavor'],
        context: 'Home cook.',
      },
    });
    expect(decision?.kind).toBe('tool_request');
    if (decision?.kind !== 'tool_request') return;
    expect(decision.tool).toBe('research_culinary');
    if (decision.tool !== 'research_culinary') return;
    const args = decision.args as Extract<typeof decision.args, { tool: 'research_culinary' }>;
    expect(args.question).toBe('What is epazote?');
    expect(args.aspects).toEqual(['flavor', 'substitutes']);
    expect(args.context).toBe('Home cook.');
  });

  it('accepts the protocol tool self-identification key in research args', () => {
    const decision = parseShisoDecision({
      kind: 'tool_request',
      tool: 'research_culinary',
      args: { tool: 'research_culinary', question: 'What is epazote?' },
    });
    expect(decision?.kind).toBe('tool_request');
    if (decision?.kind !== 'tool_request') return;
    const args = decision.args as Extract<typeof decision.args, { tool: 'research_culinary' }>;
    expect(args.question).toBe('What is epazote?');
  });

  it('turns an unusable research request into a precise research refusal, not another tool', () => {    const decision = parseShisoDecision({
      kind: 'tool_request',
      tool: 'research_culinary',
      args: { aspects: ['flavor'] },
    });
    expect(decision?.kind).toBe('tool_request');
    if (decision?.kind !== 'tool_request') return;
    expect(decision.tool).toBe('research_culinary');
    if (decision.tool !== 'research_culinary') return;
    const args = decision.args as Extract<typeof decision.args, { tool: 'research_culinary' }>;
    expect(args.question).toBe('');
  });

  it('refuses unknown research arguments instead of silently ignoring them', () => {
    const decision = parseShisoDecision({
      kind: 'tool_request',
      tool: 'research_culinary',
      args: { question: 'What is epazote?', save: true, target_servings: 6 },
    });
    expect(decision?.kind).toBe('tool_request');
    if (decision?.kind !== 'tool_request') return;
    expect(decision.tool).toBe('research_culinary');
    const args = decision.args as Extract<typeof decision.args, { tool: 'research_culinary' }>;
    expect(args.question).toBe('');
  });

  it('executes a read-only research observation and never adds save/edit fields', async () => {
    const researchCulinary = vi.fn(async () => ({
      ok: true as const,
      request_version: 'shiso_culinary_research_v1',
      question: 'Is water-bath canning safe?',
      findings: [finding],
      sources: [{ title: 'NCHFP', url: 'https://nchfp.uga.edu/how/can' }],
      skipped_sources: [],
      queries: ['canning'],
      guardian: { outcome: 'clear' as const, notes: [] },
      limitations: [],
      unresolved_aspects: [],
      conflicts: [],
      partial: false,
      cancelled: false,
      research_route: { provider: 'fixture', model: 'fixture-model' },
    }));
    const observation = await executeShisoTool(
      { tool: 'research_culinary', question: 'Is water-bath canning safe?' },
      context(researchCulinary),
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    expect(observation.tool).toBe('research_culinary');
    expect(observation.data['findings']).toHaveLength(1);
    expect(observation.data['guardian']).toEqual({ outcome: 'clear', notes: [] });
    expect(observation.data['saved']).toBeUndefined();
    expect(observation.data['applied']).toBeUndefined();
    expect(researchCulinary).toHaveBeenCalledTimes(1);
  });

  it('marks cancelled or partial research as incomplete in the observation summary', async () => {
    const researchCulinary = vi.fn(async () => ({
      ok: true as const,
      request_version: 'shiso_culinary_research_v1',
      question: 'Is water-bath canning safe?',
      findings: [finding],
      sources: [{ title: 'NCHFP', url: 'https://nchfp.uga.edu/how/can' }],
      skipped_sources: [],
      queries: [],
      guardian: { outcome: 'clear' as const, notes: ['not a certification'] },
      limitations: ['One source could not be retrieved.'],
      unresolved_aspects: ['A second source was unavailable.'],
      conflicts: [],
      partial: true,
      cancelled: true,
      research_route: { provider: 'fixture', model: 'fixture-model' },
    }));
    const observation = await executeShisoTool(
      { tool: 'research_culinary', question: 'Is water-bath canning safe?' },
      context(researchCulinary),
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    expect(observation.summary).toMatch(/cancelled before completion/i);
    expect(observation.summary).toMatch(/partial verified findings/i);
  });

  it('bounds a research question before calling the application port', async () => {
    let received = '';
    const researchCulinary = vi.fn(async ({ question }) => {
      received = question;
      return {
        ok: false as const,
        code: 'NO_SUPPORTED_RESEARCH_EVIDENCE',
        message: 'No claim could be verified.',
      };
    });
    await executeShisoTool(
      { tool: 'research_culinary', question: 'x'.repeat(2000) },
      context(researchCulinary),
    );
    expect(received.length).toBe(800);
  });

  it('reports a thrown port as unavailable instead of inventing evidence', async () => {
    const observation = await executeShisoTool(
      { tool: 'research_culinary', question: 'What is epazote?' },
      context(async () => { throw new Error('offline'); }),
    );
    expect(observation.ok).toBe(false);
    const failed = observation as Extract<typeof observation, { ok: false }>;
    expect(failed.code).toBe('research_unavailable');
  });

  it('does not present an aborted research call as completed', async () => {
    const controller = new AbortController();
    controller.abort();
    const researchCulinary = vi.fn(async () => ({
      ok: true as const,
      request_version: 'shiso_culinary_research_v1',
      question: 'What is epazote?',
      findings: [finding],
      sources: [{ title: 'NCHFP', url: 'https://nchfp.uga.edu/how/can' }],
      skipped_sources: [],
      queries: [],
      guardian: { outcome: 'not_applicable' as const, notes: [] },
      limitations: [],
      unresolved_aspects: [],
      conflicts: [],
      partial: false,
      cancelled: false,
      research_route: { provider: 'fixture', model: 'fixture-model' },
    }));
    const observation = await executeShisoTool(
      { tool: 'research_culinary', question: 'What is epazote?' },
      context(researchCulinary),
      controller.signal,
    );
    expect(observation.ok).toBe(false);
    const failed = observation as Extract<typeof observation, { ok: false }>;
    expect(failed.message).toMatch(/cancelled/i);
  });

  it('reports unavailable research honestly when no port is mounted', async () => {
    const observation = await executeShisoTool(
      { tool: 'research_culinary', question: 'What is epazote?' },
      context(undefined),
    );
    expect(observation.ok).toBe(false);
    if (observation.ok) return;
    const failed = observation as Extract<typeof observation, { ok: false }>;
    expect(failed.code).toBe('research_unavailable');
    expect(failed.message).toMatch(/answer from your own culinary knowledge/i);
  });

  it('does not turn an unverified search into evidence', async () => {
    const observation = await executeShisoTool(
      { tool: 'research_culinary', question: 'What is epazote?' },
      context(async () => ({
        ok: false,
        code: 'NO_SUPPORTED_RESEARCH_EVIDENCE',
        message: 'No claim could be verified.',
      })),
    );
    expect(observation.ok).toBe(false);
    if (observation.ok) return;
    const failed = observation as Extract<typeof observation, { ok: false }>;
    expect(failed.code).toBe('research_not_verified');
  });

  it('loads the research evidence module only after a research observation', () => {
    const base = {
      turn_version: 'shiso_turn_request_v1',
      user_message: 'What is epazote?',
      history: [],
      context: {
        recipe: null,
        nutrition: {
          available: false,
          summary: null,
          unresolvedCount: 0,
          needsAmountCount: 0,
          needsMatchCount: 0,
          unsavedWorkingReview: false,
        },
        recipeKey: null,
        sessionIdentity: null,
      },
      model_invocations_used: 0,
      tool_calls_used: 0,
    } as const;
    expect(buildShisoSystemPrompt(base as never, 'craft')).not.toContain(SHISO_RESEARCH_MODULE);
    const withResearch = {
      ...base,
      observation: { ok: true, tool: 'research_culinary', summary: '1 verified claim', data: {} },
    } as never;
    expect(buildShisoSystemPrompt(withResearch, 'craft')).toContain('INVESTIGATION CAPABILITY MODULE');
    expect(buildShisoSystemPrompt(withResearch, 'craft')).toContain('Never present a search lead as a verified source');
  });
});
