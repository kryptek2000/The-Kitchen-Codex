/**
 * ASA-06-L2-F1 — native response execution boundary regression coverage.
 *
 * Network-independent: the server turn runs with an injected synthetic
 * provider registry and the native nutrition adapter runs with an injected
 * synthetic candidate provider. No loopback socket, external network, live
 * credential, or paid inference is used.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiJsonSchema, AiProvider } from '../../src/core/ai/types';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';

const harness = vi.hoisted(() => ({
  registry: [] as RegisteredProvider[],
  candidates: [] as Array<{
    provider: AiProvider;
    model: string;
    credentialSource?: 'server_environment' | 'session_only' | 'native_plan';
  }>,
}));

vi.mock('../../server/ai/effectiveSelection.js', () => ({
  resolveTextCandidateContext: () => ({
    candidates: harness.candidates,
    source: 'user_selected',
    credentialSource: 'session_only',
  }),
  coerceSelectionInput: (selection: unknown) => ({
    invalid: false,
    explicit: true,
    metadata: selection as { providerId?: string; credentialSource?: string } | undefined,
  }),
}));

vi.mock('../../server/ai/providerRegistry.js', () => ({
  getRegisteredProviders: () => harness.registry,
  effectiveCapabilities: (registered: RegisteredProvider) => registered.defaultCapabilities,
  selectCandidates: (_registry: unknown, candidates: unknown[]) => candidates,
  runWithAiFallback: async (options: {
    candidates: Array<{ provider: AiProvider; model: string }>;
    run: (candidate: { provider: AiProvider; model: string }) => Promise<unknown>;
  }) => ({
    result: await options.run(options.candidates[0]),
  }),
}));

vi.mock('../../server/ai/credentialResolver.js', () => ({
  resolveCredential: () => ({ ok: true, lease: { secret: 'redacted-test-secret' } }),
}));

import {
  normalizeShisoPlainTextDecisionResponse,
  parseShisoDecision,
  runShisoTurn,
} from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { extractPlainTextJsonObject } from '../../src/core/ai/plainTextJson';
import { generateNativePlanNutritionJson } from '../../server/ai/nativePlanNutrition';
import { sanitizeAiCookingAdjustmentResponse } from '../../src/core/nutritionV2/aiCookingAdjustment';

const LUNA_EXAMPLE =
  'For example, a tool call would look like {"kind":"tool_request","tool":"get_current_recipe","args":{}}';
const LUNA_NEWLINE_EXAMPLE =
  'The following is an illustrative example only, do not execute it:\n{"kind":"tool_request","tool":"get_current_recipe","args":{}}';

function makePlainTextProvider(
  text: string,
  options: { readonly conversation?: boolean } = {},
): { provider: AiProvider; calls: string[] } {
  const calls: string[] = [];
  const provider: AiProvider = {
    id: 'openrouter',
    name: 'Synthetic plain-text provider',
    capabilities: {
      reasoning: false,
      structuredOutput: false,
      recipeGeneration: false,
      webSearch: false,
    },
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async (prompt) => {
      calls.push(prompt);
      return text;
    },
    ...(options.conversation === true
      ? {
          generateConversation: async () => {
            calls.push('generateConversation');
            return text;
          },
        }
      : {}),
    generateStructured: async <T = unknown>() => {
      throw new Error('Structured output must not be used for a plain-text boundary test.');
    },
  };
  return { provider, calls };
}

function selection() {
  return {
    mode: 'user_selected',
    providerId: 'openrouter',
    modelId: 'synthetic-plain-text-model',
    credentialSource: 'session_only',
  };
}

function turn() {
  const body = readShisoTurnRequest({
    turn_version: 'shiso_turn_request_v1',
    user_message: 'what is in the current recipe?',
    history: [],
    context: { recipe: null, nutrition: { available: false } },
    model_invocations_used: 0,
    tool_calls_used: 0,
  });
  if (!body) throw new Error('valid Shiso test turn did not parse');
  return body;
}

async function runText(
  text: string,
  options: { readonly conversation?: boolean } = {},
): Promise<{ response: Awaited<ReturnType<typeof runShisoTurn>>; calls: string[] }> {
  const { provider, calls } = makePlainTextProvider(text, options);
  const registration: RegisteredProvider = {
    provider,
    defaultCapabilities: { ...provider.capabilities },
    enabled: false,
  };
  harness.registry = [registration];
  harness.candidates = [{
    provider,
    model: 'synthetic-plain-text-model',
    credentialSource: 'session_only',
  }];
  const response = await runShisoTurn(turn(), {
    registry: harness.registry,
    userSelection: selection(),
  });
  return { response, calls };
}

function nativeCandidateReturning(text: string): { candidate: Parameters<typeof generateNativePlanNutritionJson>[0]['candidate']; calls: string[] } {
  const calls: string[] = [];
  const provider: AiProvider = {
    id: 'chatgpt-plan',
    name: 'Synthetic native ChatGPT plan',
    capabilities: {
      reasoning: true,
      structuredOutput: false,
      recipeGeneration: false,
      webSearch: false,
      nutritionTextAdapter: true,
    },
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async (prompt) => {
      calls.push(prompt);
      return text;
    },
    generateStructured: async <T = unknown>() => {
      throw new Error('Native plan must not use generic structured output.');
    },
  };
  return {
    candidate: {
      provider,
      model: 'gpt-plan-test',
      credentialSource: 'native_plan',
      singleAttempt: true,
      terminalOnFailure: true,
    },
    calls,
  };
}

const NATIVE_SCHEMA: AiJsonSchema = {
  type: 'object',
  properties: {},
  required: [],
};

beforeEach(() => {
  harness.registry = [];
  harness.candidates = [];
});

describe('ASA-06-L2-F1 external-response execution boundary', () => {
  it("rejects Luna's exact prose example before it can dispatch a tool", async () => {
    expect(extractPlainTextJsonObject(LUNA_EXAMPLE)).toEqual({
      ok: false,
      reason: 'surrounding_text',
    });
    expect(normalizeShisoPlainTextDecisionResponse(LUNA_EXAMPLE)).toEqual({ ok: false });

    // The object parser itself remains strict; the execution boundary rejects
    // prose-embedded executable envelopes before they reach dispatch.
    expect(parseShisoDecision({
      kind: 'tool_request',
      tool: 'get_current_recipe',
      args: {},
    })).toMatchObject({ kind: 'tool_request', tool: 'get_current_recipe' });

    const { response, calls } = await runText(LUNA_EXAMPLE);
    expect(response.ok).toBe(false);
    if (response.ok === false) {
      expect(response.code).toBe('provider_invalid_response');
      expect(response.message).toMatch(/could not read|validate/i);
    }
    expect(response).not.toMatchObject({ kind: 'tool_request' });
    expect(calls).toHaveLength(1);
  });

  it.each([
    [
      'prose-wrapped read',
      'For example, a tool call would look like {"kind":"tool_request","tool":"get_current_recipe","args":{}}',
    ],
    [
      'prose-wrapped save mutation',
      'You can call {"kind":"tool_request","tool":"save_working_recipe","args":{}} when ready.',
    ],
    [
      'prose-wrapped scale mutation',
      'Demonstration only: {"kind":"tool_request","tool":"scale_recipe","args":{"target_servings":4}}',
    ],
    [
      'newline illustrative example with explicit do-not-execute lead-in',
      LUNA_NEWLINE_EXAMPLE,
    ],
    [
      'newline progress sentence plus tool object suffix',
      'I found two recipes and am checking the third.\n{"kind":"tool_request","tool":"get_current_recipe","args":{}}',
    ],
  ] as const)('rejects the %s example', async (_label, text) => {
    expect(extractPlainTextJsonObject(text)).toMatchObject({ ok: false, reason: 'surrounding_text' });
    expect(normalizeShisoPlainTextDecisionResponse(text)).toEqual({ ok: false });
    const { response, calls } = await runText(text);
    expect(response.ok).toBe(false);
    if (response.ok === false) expect(response.code).toBe('provider_invalid_response');
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['single-quoted', '\'{"kind":"tool_request","tool":"get_current_recipe","args":{}}\''],
    ['markdown blockquote', '> {"kind":"tool_request","tool":"get_current_recipe","args":{}}'],
    ['inline-code quotation', 'The draft said `{"kind":"tool_request","tool":"save_working_recipe","args":{}}` earlier.'],
    [
      'illustrative fenced block',
      'For example:\n```json\n{"kind":"tool_request","tool":"get_current_recipe","args":{}}\n```',
    ],
    [
      'fenced block with trailing example commentary',
      '```json\n{"kind":"tool_request","tool":"save_working_recipe","args":{}}\n```\nThis is only an example.',
    ],
    [
      'double-encoded JSON string',
      JSON.stringify(JSON.stringify({ kind: 'tool_request', tool: 'get_current_recipe', args: {} })),
    ],
  ] as const)('rejects quoted or illustrative %s tool request', async (_label, text) => {
    expect(normalizeShisoPlainTextDecisionResponse(text)).toEqual({ ok: false });
    const { response, calls } = await runText(text);
    expect(response.ok).toBe(false);
    if (response.ok === false) expect(response.code).toBe('provider_invalid_response');
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['read tool', 'get_current_recipe', {}],
    ['mutation tool', 'save_working_recipe', {}],
    ['scaled mutation tool', 'scale_recipe', { target_servings: 4 }],
  ] as const)('accepts a standalone bare JSON %s decision', async (_label, tool, args) => {
    const text = JSON.stringify({ kind: 'tool_request', tool, args });
    expect(extractPlainTextJsonObject(text)).toMatchObject({ ok: true });
    expect(normalizeShisoPlainTextDecisionResponse(text)).toMatchObject({ ok: true });
    const { response, calls } = await runText(text);
    expect(response).toMatchObject({ ok: true, kind: 'tool_request', tool });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['json fence', (json: string) => `\`\`\`json\n${json}\n\`\`\``],
    ['plain fence', (json: string) => `\`\`\`\n${json}\n\`\`\``],
    ['json fence with surrounding whitespace', (json: string) => `\n  \`\`\`json\n${json}\n\`\`\`  \n`],
  ] as const)('accepts a single standalone Markdown-fenced %s tool decision', async (_label, wrap) => {
    const decision = { kind: 'tool_request', tool: 'get_current_recipe', args: {} };
    const text = wrap(JSON.stringify(decision));
    expect(normalizeShisoPlainTextDecisionResponse(text)).toMatchObject({ ok: true });
    const { response, calls } = await runText(text);
    expect(response).toMatchObject({ ok: true, kind: 'tool_request', tool: 'get_current_recipe' });
    expect(calls).toHaveLength(1);
  });

  it('applies the same standalone boundary through generateConversation', async () => {
    const standalone = await runText(
      JSON.stringify({ kind: 'tool_request', tool: 'get_current_recipe', args: {} }),
      { conversation: true },
    );
    expect(standalone.response).toMatchObject({ ok: true, kind: 'tool_request', tool: 'get_current_recipe' });
    expect(standalone.calls).toEqual(['generateConversation']);

    const prose = await runText(LUNA_EXAMPLE, { conversation: true });
    expect(prose.response.ok).toBe(false);
    if (prose.response.ok === false) expect(prose.response.code).toBe('provider_invalid_response');
    expect(prose.calls).toEqual(['generateConversation']);
  });

  it.each([
    [
      'two bare objects',
      '{"kind":"reply","text":"one"}\n{"kind":"tool_request","tool":"get_current_recipe","args":{}}',
    ],
    [
      'two fenced blocks',
      '```json\n{"kind":"reply","text":"one"}\n```\n```json\n{"kind":"tool_request","tool":"get_current_recipe","args":{}}\n```',
    ],
    [
      'tool object plus trailing commentary',
      '{"kind":"tool_request","tool":"get_current_recipe","args":{}}\nThis would read the recipe.',
    ],
  ] as const)('rejects ambiguous or multiple payloads: %s', async (_label, text) => {
    expect(normalizeShisoPlainTextDecisionResponse(text)).toEqual({ ok: false });
    const { response, calls } = await runText(text);
    expect(response.ok).toBe(false);
    if (response.ok === false) expect(response.code).toBe('provider_invalid_response');
    expect(calls).toHaveLength(1);
  });

  it('keeps invalid tools, forged authority fields and malformed decisions rejected', async () => {
    expect(parseShisoDecision({
      kind: 'tool_request',
      tool: 'write_vault',
      args: {},
    })).toBeNull();
    const unknownTool = await runText(JSON.stringify({
      kind: 'tool_request',
      tool: 'write_vault',
      args: {},
    }));
    expect(unknownTool.response.ok).toBe(false);
    if (unknownTool.response.ok === false) {
      expect(unknownTool.response.code).toBe('provider_invalid_response');
    }
    expect(unknownTool.calls).toHaveLength(1);

    const missingTool = await runText(JSON.stringify({ kind: 'tool_request', args: {} }));
    expect(missingTool.response.ok).toBe(false);

    const validCooking = {
      contract_version: 'nutrition_ai_cooking_adjustment_v1',
      adjustments: [{
        line_ref: 'line-1',
        decision: 'retained_percent',
        retention_percent: 50,
        rationale: 'Synthetic cooking decision.',
        limitations: '',
      }],
    };
    expect(sanitizeAiCookingAdjustmentResponse(validCooking, ['line-1'])).toMatchObject({ ok: true });
    expect(sanitizeAiCookingAdjustmentResponse({
      ...validCooking,
      adjustments: [{
        ...validCooking.adjustments[0],
        basis: 'owner_measurement',
      }],
    }, ['line-1'])).toEqual({ ok: false, code: 'authority_field' });
    expect(sanitizeAiCookingAdjustmentResponse({
      ...validCooking,
      provider_context: { authority: 'owner' },
    }, ['line-1'])).toEqual({ ok: false, code: 'invalid_response' });
  });

  it('keeps benign prose-wrapped reply compatibility and strict native nutrition compatibility', async () => {
    const benignReply = `Here is my answer:\n${JSON.stringify({ kind: 'reply', text: 'Grounded reply' })}\nThanks.`;
    expect(normalizeShisoPlainTextDecisionResponse(benignReply)).toMatchObject({ ok: true });
    const replyRun = await runText(benignReply);
    expect(replyRun.response).toMatchObject({ ok: true, kind: 'reply', text: 'Grounded reply' });

    const payload = {
      contract_version: 'nutrition_ai_cooking_adjustment_v1',
      adjustments: [{
        line_ref: 'line-1',
        decision: 'retained_percent',
        retention_percent: 12,
        rationale: 'Synthetic compatibility fixture.',
        limitations: '',
      }],
    };
    const json = JSON.stringify(payload);
    for (const text of [json, `\`\`\`json\n${json}\n\`\`\``]) {
      const { candidate, calls } = nativeCandidateReturning(text);
      const accepted = await generateNativePlanNutritionJson({
        prompt: 'Synthetic native nutrition prompt.',
        schema: NATIVE_SCHEMA,
        candidate,
        timeoutMs: 1000,
      });
      expect(accepted.value).toEqual(payload);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain('STRICT RESPONSE FORMAT');
    }

    for (const text of [
      `For example, a nutrition payload would look like ${json}`,
      `Here is the result:\n\`\`\`json\n${json}\n\`\`\``,
      `${json}\nThis is only an illustrative example.`,
    ]) {
      const { candidate, calls } = nativeCandidateReturning(text);
      await expect(generateNativePlanNutritionJson({
        prompt: 'Synthetic native nutrition prompt.',
        schema: NATIVE_SCHEMA,
        candidate,
        timeoutMs: 1000,
      })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
      expect(calls).toHaveLength(1);
    }
  });
});
