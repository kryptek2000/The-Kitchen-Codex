// @vitest-environment node
/**
 * NUT-INTEL-01-LA1-F3 — prompt integrity.
 *
 * The 12,000-character context budget is a priority budget, not a truncation
 * point. Current tool evidence must remain a complete JSON boundary, and a
 * nutrition observation must keep saved and working revisions distinct even
 * when older history would otherwise consume the budget.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  buildUserBlock,
  runShisoTurn,
  SHISO_SYSTEM_PROMPT,
} from '../../server/shiso/conversationTurn';
import {
  SHISO_LIMITS,
  SHISO_TURN_CONTRACT_VERSION,
  type ShisoObservation,
  type ShisoTurnRequestBody,
} from '../../src/core/shiso/protocol';
import { NUTRIENT_IDS, NUTRIENT_REGISTRY } from '../../src/core/nutritionV2/nutrients';
import type { AiProvider } from '../../src/core/ai/types';

function nutrients(calories: number, protein: number | null) {
  return NUTRIENT_IDS.map((id) => ({
    id,
    label: NUTRIENT_REGISTRY[id].label,
    unit: NUTRIENT_REGISTRY[id].unit,
    amount: id === 'calories' ? calories : id === 'protein' ? protein : null,
    coverage: id === 'calories' ? 'partial' : id === 'protein' && protein !== null ? 'complete' : 'missing',
    explicit_zero: false,
  }));
}

function observation(args: {
  readonly state: 'saved_stale' | 'working_unsaved';
  readonly calories: number;
  readonly current: boolean;
  readonly digest: string;
  readonly stale: boolean;
  readonly protein: number | null;
  readonly note: string;
}): Record<string, unknown> {
  return {
    version: 'shiso_nutrition_observation_v1',
    available: true,
    state: args.state,
    complete: true,
    totals_complete: false,
    current: args.current,
    servings: { base: 2, current_recipe: 2 },
    totals: {
      entire_recipe: {
        calories: args.calories,
        protein: args.protein,
        carbohydrates: args.state === 'working_unsaved' ? 1.14 : null,
        fat: args.state === 'working_unsaved' ? 55.86 : null,
        fiber: null,
        sodium: null,
      },
      per_serving: {
        calories: args.calories / 2,
        protein: args.protein === null ? null : args.protein / 2,
        carbohydrates: args.state === 'working_unsaved' ? 0.57 : null,
        fat: args.state === 'working_unsaved' ? 27.93 : null,
        fiber: null,
        sodium: null,
      },
    },
    nutrients: {
      entire_recipe: nutrients(args.calories, args.protein),
      per_serving: nutrients(args.calories / 2, args.protein === null ? null : args.protein / 2),
    },
    coverage: {
      total: 3,
      resolved: 3,
      source_backed: 2,
      ai_estimated: 0,
      unresolved: 0,
      excluded: 0,
      partial_known: 1,
      complete: true,
      reconciled: true,
    },
    provenance: {
      kind: args.state === 'working_unsaved' ? 'advanced_working' : 'advanced_saved',
      status: args.state === 'working_unsaved' ? 'complete' : 'complete',
      stale: args.stale,
      stale_reasons: args.stale ? ['working ingredient revision changed'] : [],
      computed_at: null,
      ingredient_digest: args.digest,
      source_releases: { usda_fdc: 'test-release' },
      verification_required: false,
      schema: null,
    },
    line_refs: ['ing:0:a0c781bf484f', 'ing:1:db8a11e60a36', 'ing:2:d52055527ce4'],
    notes: [args.note],
  };
}

const savedA = observation({
  state: 'saved_stale',
  calories: 111,
  current: false,
  digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  stale: true,
  protein: null,
  note: 'These saved values belong to the previous ingredient revision; the current working ingredients have changed.',
});

const workingB = observation({
  state: 'working_unsaved',
  calories: 399,
  current: true,
  digest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  stale: false,
  protein: 2.15,
  note: 'These values are a calculated review only; they are not applied or saved.',
});

const observationForTurn: ShisoObservation = {
  ok: true,
  tool: 'get_nutrition_review',
  summary: '3 ingredient lines: 2 source-backed, 0 AI-estimated, 0 unresolved.',
  data: {
    nutrition_state: 'saved_stale',
    review_open: true,
    review_current: true,
    review_stale: false,
    active_nutrition: savedA,
    saved_nutrition: savedA,
    working_review: workingB,
    canonical_totals: (savedA as { totals: unknown }).totals,
    summary: '3 ingredient lines: 2 source-backed, 0 AI-estimated, 0 unresolved.',
    coverage_summary: 'Saved coverage: 3/3 accounted for; 0 unresolved.',
    unsaved_working_review: true,
    working_copy_applied: false,
    total_ingredient_lines: 3,
    resolved: 3,
    unresolved_count: 0,
    source_backed: 2,
    ai_estimated: 0,
    excluded: 0,
    partial_known: 1,
    needs_attention: 0,
    needs_amount: 0,
    needs_match: 0,
    review_suggested: 0,
    counts_reconcile: true,
    alternative_scenarios: [],
  },
};

function turnBody(): ShisoTurnRequestBody {
  const history = Array.from({ length: 20 }, (_, index) => ({
    role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    text: `Earlier message ${index}: ${'cooking context '.repeat(50)}`,
  }));
  return {
    turn_version: SHISO_TURN_CONTRACT_VERSION,
    user_message: 'Which calories are saved, and which are calculated for the corrected ingredients?',
    history,
    continuation: {
      earlier_user_messages: ['Earlier user statement '.repeat(20)],
      earlier_assistant_messages: ['Earlier model reply '.repeat(20)],
      verified_findings: [
        { tool: 'correct_nutrition_ingredient', ok: true, summary: 'Corrected raw rice to cooked rice.' },
      ],
      working_state: 'Unsaved working recipe: 1 change (raw rice to cooked rice).',
    },
    context: {
      recipe: { title: 'Correction Fixture', servings: 2, ingredientCount: 3, stepCount: 1 },
      nutrition: {
        available: true,
        summary: '3 ingredient lines: 2 source-backed, 0 unresolved.',
        unresolvedCount: 0,
        needsAmountCount: 0,
        needsMatchCount: 0,
        unsavedWorkingReview: true,
      },
      recipeKey: 'correction-fixture',
      sessionIdentity: 'test-session',
    },
    observation: observationForTurn,
    collected: [
      { tool: 'get_current_recipe', ok: true, summary: 'Correction Fixture — 3 ingredients, 1 step(s)' },
      { tool: 'get_nutrition_review', ok: true, summary: '3 ingredient lines: 2 source-backed, 0 AI-estimated, 0 unresolved.' },
      { tool: 'get_nutrition_review', ok: true, summary: '3 ingredient lines: 2 source-backed, 0 AI-estimated, 0 unresolved.' },
    ],
    finalize: true,
    model_invocations_used: 1,
    tool_calls_used: 1,
  };
}

function toolResultJson(prompt: string): Record<string, unknown> {
  const start = prompt.indexOf('=== TOOL RESULT');
  const end = prompt.indexOf('=== END TOOL RESULT ===');
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const line = prompt
    .slice(start, end)
    .split('\n')
    .find((entry) => entry.startsWith('{"'));
  expect(line).toBeDefined();
  return JSON.parse(line as string) as Record<string, unknown>;
}

describe('NUT-INTEL-01-LA1-F3 — model-facing prompt integrity', () => {
  beforeAll(() => {
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('reproduces the oversized raw observation and keeps a complete compact tool result', () => {
    const raw = JSON.stringify(observationForTurn);
    expect(raw.length).toBeGreaterThan(SHISO_LIMITS.maxContextChars);
    const block = buildUserBlock(turnBody());
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    expect(block).toContain('=== TOOL RESULT');
    expect(block).toContain('=== END TOOL RESULT ===');
    expect(block).toContain('earlier messages omitted');
    const parsed = toolResultJson(block);
    expect((parsed['saved_nutrition'] as Record<string, unknown>)['state']).toBe('saved_stale');
    expect(((parsed['saved_nutrition'] as Record<string, unknown>)['totals'] as Record<string, unknown>)['entire_recipe']).toMatchObject({ calories: 111 });
    expect((parsed['working_review'] as Record<string, unknown>)['state']).toBe('working_unsaved');
    expect(((parsed['working_review'] as Record<string, unknown>)['totals'] as Record<string, unknown>)['entire_recipe']).toMatchObject({ calories: 399 });
    expect(parsed['active_nutrition_ref']).toBe('saved');
    expect((parsed['active_nutrition'] as Record<string, unknown>)['ref']).toBe('saved');
    expect((parsed['saved_nutrition'] as Record<string, unknown>)['current']).toBe(false);
  });

  it('verifies the actual provider-bound prompt, not only the local block', async () => {
    let captured = '';
    const provider: AiProvider = {
      id: 'gemini',
      name: 'Synthetic prompt-capture provider',
      capabilities: { reasoning: true, structuredOutput: true, recipeGeneration: false, webSearch: false },
      isAvailable: () => true,
      testConnection: async () => true,
      generate: async (prompt) => {
        captured = prompt;
        return JSON.stringify({ kind: 'reply', text: 'ok' });
      },
      generateStructured: async <T,>(prompt: string): Promise<T> => {
        captured = prompt;
        return { kind: 'reply', text: 'ok' } as T;
      },
    };
    const registry = [{
      provider,
      defaultCapabilities: { ...provider.capabilities },
      enabled: true,
      defaultFallback: true,
    }];
    const result = await runShisoTurn(turnBody(), {
      registry,
      userSelection: undefined,
    });
    expect(result.ok).toBe(true);
    expect(captured).toContain('=== TOOL RESULT');
    expect(captured).toContain('=== END TOOL RESULT ===');
    expect(captured).toContain('"calories":111');
    expect(captured).toContain('"calories":399');
    const blockLength = captured.length - SHISO_SYSTEM_PROMPT.length - 2;
    expect(blockLength).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    const parsed = toolResultJson(captured);
    expect((parsed['saved_nutrition'] as Record<string, unknown>)['state']).toBe('saved_stale');
    expect((parsed['working_review'] as Record<string, unknown>)['state']).toBe('working_unsaved');
  });
});
