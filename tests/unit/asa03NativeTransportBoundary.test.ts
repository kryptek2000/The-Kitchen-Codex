/**
 * ASA-03-F1 — native transport boundary.
 *
 * The desktop ChatGPT service owns a 20,000-character instruction ceiling.
 * These tests compose the real SHISO instruction field, validate it with the
 * actual desktop request validator, and exercise the provider/bridge
 * serializers. No Electron, OAuth or live provider is involved.
 */

import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildShisoPromptParts, SHISO_TEXT_DECISION_CONTRACT } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { SHISO_LIMITS, SHISO_TOOL_NAMES } from '../../src/core/shiso/protocol';
import { ChatGptPlanProvider } from '../../server/ai/chatGptPlanProvider';
import {
  CHATGPT_PLAN_MAX_INSTRUCTIONS_CHARS,
  inferWithChatGptPlan,
} from '../../server/ai/chatGptPlanBridge';

const require = createRequire(import.meta.url);
const { MAX_INSTRUCTIONS_CHARS, validateRequest } = require('../../desktop/chatgpt/service.cjs');
const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-5.1';
const NOW = new Date('2026-12-13T12:00:00Z');
const ORIGINAL_ENV = {
  runtime: process.env.TKC_DESKTOP_RUNTIME,
  url: process.env.TKC_CHATGPT_PLAN_BRIDGE_URL,
  token: process.env.TKC_CHATGPT_PLAN_BRIDGE_TOKEN,
};

const ALL_TOOLS = [...SHISO_TOOL_NAMES];
const VAULT_NUTRITION_TOOLS = [
  'get_capability_status',
  'get_vault_status',
  'get_vault_index',
  'search_vault_recipes',
  'get_vault_recipe',
  'select_vault_recipe',
  'inventory_vault_images',
  'get_nutrition_review',
  'get_branded_evidence',
  'investigate_ingredient_amount',
  'investigate_unresolved_ingredients',
] as const;
const KITCHEN_TOOLS = [
  ...VAULT_NUTRITION_TOOLS,
  'get_kitchen_context',
  'propose_kitchen_task',
  'update_meal_plan',
  'prepare_shopping_list',
  'start_cooking_mode',
  'manage_timer',
] as const;
const DOMAINS = [
  { name: 'nutrition', tool: 'get_nutrition_review' },
  { name: 'kitchen', tool: 'get_kitchen_context' },
  { name: 'vault', tool: 'search_vault_recipes' },
  { name: 'research', tool: 'research_culinary' },
] as const;

function body(message: string, extra: Record<string, unknown> = {}) {
  const parsed = readShisoTurnRequest({
    turn_version: 'shiso_turn_request_v1',
    user_message: message,
    history: [],
    context: { recipe: null, nutrition: { available: false } },
    model_invocations_used: 0,
    tool_calls_used: 0,
    ...extra,
  });
  if (!parsed) throw new Error('invalid fixture body');
  return parsed;
}

function composed(request: ReturnType<typeof body>) {
  const parts = buildShisoPromptParts(request, { now: NOW, timeZone: 'UTC' });
  const instructions = `${parts.instructions}\n\n${SHISO_TEXT_DECISION_CONTRACT}`;
  return { parts, instructions };
}

function validate(instructions: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>) {
  return validateRequest({ model: MODEL, input: messages, instructions });
}

afterEach(() => {
  vi.unstubAllGlobals();
  if (ORIGINAL_ENV.runtime === undefined) delete process.env.TKC_DESKTOP_RUNTIME;
  else process.env.TKC_DESKTOP_RUNTIME = ORIGINAL_ENV.runtime;
  if (ORIGINAL_ENV.url === undefined) delete process.env.TKC_CHATGPT_PLAN_BRIDGE_URL;
  else process.env.TKC_CHATGPT_PLAN_BRIDGE_URL = ORIGINAL_ENV.url;
  if (ORIGINAL_ENV.token === undefined) delete process.env.TKC_CHATGPT_PLAN_BRIDGE_TOKEN;
  else process.env.TKC_CHATGPT_PLAN_BRIDGE_TOKEN = ORIGINAL_ENV.token;
});

describe('ASA-03-F1 native instruction boundary', () => {
  it('uses the desktop service limit and enforces its exact boundary', () => {
    expect(CHATGPT_PLAN_MAX_INSTRUCTIONS_CHARS).toBe(MAX_INSTRUCTIONS_CHARS);
    expect(() => validate('x'.repeat(MAX_INSTRUCTIONS_CHARS), [{ role: 'user', content: 'x' }])).not.toThrow();
    expect(() => validate('x'.repeat(MAX_INSTRUCTIONS_CHARS + 1), [{ role: 'user', content: 'x' }])).toThrow();
  });

  it.each([
    ['greeting', body('Good morning!', { available_tools: ALL_TOOLS })],
    ['review open', body('Review this', {
      available_tools: ALL_TOOLS,
      context: {
        recipe: null,
        nutrition: { available: true, unresolvedCount: 1, needsAmountCount: 0, needsMatchCount: 1, unsavedWorkingReview: false },
      },
    })],
    ['nutrition observation', body('Review this', {
      available_tools: ALL_TOOLS,
      observation: { ok: true, tool: 'get_nutrition_review', summary: 'review', data: {} },
    })],
    ['nutrition observation with fixture availability', body('Review this', {
      available_tools: VAULT_NUTRITION_TOOLS,
      observation: { ok: true, tool: 'get_nutrition_review', summary: 'review', data: {} },
    })],
    ['capability status', body('Review this', {
      available_tools: ALL_TOOLS,
      observation: { ok: true, tool: 'get_capability_status', summary: 'status', data: {} },
    })],
    ['kitchen without availability', body('Plan it', {
      observation: { ok: true, tool: 'get_kitchen_context', summary: 'kitchen', data: {} },
    })],
    ['kitchen with availability', body('Plan it', {
      available_tools: ALL_TOOLS,
      observation: { ok: true, tool: 'get_kitchen_context', summary: 'kitchen', data: {} },
    })],
    ['kitchen with fixture availability', body('Plan it', {
      available_tools: KITCHEN_TOOLS,
      observation: { ok: true, tool: 'get_kitchen_context', summary: 'kitchen', data: {} },
    })],
    ['combined nutrition and Vault', body('Compare', {
      available_tools: ALL_TOOLS,
      collected: [
        { tool: 'get_nutrition_review', ok: true, summary: 'review' },
        { tool: 'get_vault_recipe', ok: true, summary: 'recipe' },
      ],
    })],
    ['research observation', body('Research', {
      available_tools: ALL_TOOLS,
      observation: { ok: true, tool: 'research_culinary', summary: 'research', data: {} },
    })],
    ['Vault retrieval', body('Find', {
      available_tools: ALL_TOOLS,
      observation: { ok: true, tool: 'search_vault_recipes', summary: 'search', data: {} },
    })],
    ['propose kitchen observation', body('Plan it', {
      available_tools: ALL_TOOLS,
      observation: { ok: true, tool: 'propose_kitchen_task', summary: 'task', data: {} },
    })],
    ['all domains collected', body('Everything', {
      available_tools: ALL_TOOLS,
      collected: DOMAINS.map((domain) => ({ tool: domain.tool, ok: true, summary: domain.name })),
    })],
  ] as const)('%s is accepted by the actual desktop validator', (_name, request) => {
    const { parts, instructions } = composed(request);
    expect(instructions.length).toBeLessThanOrEqual(MAX_INSTRUCTIONS_CHARS);
    expect(() => validate(instructions, [...parts.messages])).not.toThrow();
  });

  it('covers every fixed-domain module combination with full, split and empty availability', () => {
    const availability = [ALL_TOOLS, ALL_TOOLS.slice(0, 16), []];
    for (let mask = 0; mask < 16; mask += 1) {
      const collected = DOMAINS.filter((_, index) => (mask & (1 << index)) !== 0)
        .map((domain) => ({ tool: domain.tool, ok: true, summary: domain.name }));
      for (const available_tools of availability) {
        const request = body('Complete the objective', {
          available_tools,
          ...(collected.length > 0 ? { collected } : {}),
        });
        const { parts, instructions } = composed(request);
        expect(instructions.length, `mask ${mask}`).toBeLessThanOrEqual(MAX_INSTRUCTIONS_CHARS - 400);
        expect(() => validate(instructions, [...parts.messages]), `mask ${mask}`).not.toThrow();
      }
    }
  });

  it('accepts long native history with all domain evidence', () => {
    const history = Array.from({ length: SHISO_LIMITS.maxHistoryMessages }, (_, index) => ({
      role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
      text: `message-${index} ` + 'x'.repeat(500),
    }));
    const request = body('Everything', {
      available_tools: [],
      history,
      collected: DOMAINS.map((domain) => ({ tool: domain.tool, ok: true, summary: domain.name })),
    });
    const { parts, instructions } = composed(request);
    expect(parts.messages.length).toBeLessThanOrEqual(SHISO_LIMITS.maxHistoryMessages + 1);
    expect(instructions.length).toBeLessThanOrEqual(MAX_INSTRUCTIONS_CHARS - 400);
    expect(() => validate(instructions, [...parts.messages])).not.toThrow();
  });

  it('loads kitchen guidance for a standalone propose_kitchen_task observation', () => {
    const { instructions } = composed(body('Plan it', {
      available_tools: ALL_TOOLS,
      observation: { ok: true, tool: 'propose_kitchen_task', summary: 'task', data: {} },
    }));
    expect(instructions).toContain('AGENTIC KITCHEN MODULE');
    expect(instructions).toContain('propose_kitchen_task');
  });

  it('serializes the exact bounded instructions through the ChatGPT plan provider', async () => {
    const captured: Array<Record<string, unknown>> = [];
    const provider = new ChatGptPlanProvider({
      accountKey: ACCOUNT,
      inferFn: async (options) => {
        validateRequest({
          model: options.model,
          input: options.input,
          instructions: options.instructions,
        });
        captured.push(options as unknown as Record<string, unknown>);
        return '{"kind":"reply","text":"ok"}';
      },
    });
    (provider as unknown as { isAvailable: () => boolean }).isAvailable = () => true;

    const request = body('Everything', {
      available_tools: ALL_TOOLS,
      collected: DOMAINS.map((domain) => ({ tool: domain.tool, ok: true, summary: domain.name })),
    });
    const { parts, instructions } = composed(request);
    const reply = await provider.generateConversation({
      instructions,
      messages: [...parts.messages],
    }, { model: MODEL });
    expect(reply).toContain('ok');
    expect(captured).toHaveLength(1);
    expect(captured[0]?.['instructions']).toBe(instructions);
    expect(captured[0]?.['input']).toEqual([...parts.messages]);
  });

  it('serializes the bounded request through the actual bridge client and desktop validator', async () => {
    process.env.TKC_DESKTOP_RUNTIME = '1';
    process.env.TKC_CHATGPT_PLAN_BRIDGE_URL = 'http://127.0.0.1:12345';
    process.env.TKC_CHATGPT_PLAN_BRIDGE_TOKEN = 't'.repeat(64);
    const captured: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body?: string }) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      captured.push(body);
      validateRequest({
        model: body['model'] as string,
        input: body['input'] as Array<{ role: 'user' | 'assistant'; content: string }>,
        instructions: body['instructions'] as string,
      });
      return new Response(JSON.stringify({
        ok: true,
        value: { text: '{"kind":"reply","text":"ok"}', completed: true },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const request = body('Everything', {
      available_tools: ALL_TOOLS,
      collected: DOMAINS.map((domain) => ({ tool: domain.tool, ok: true, summary: domain.name })),
    });
    const { parts, instructions } = composed(request);
    const text = await inferWithChatGptPlan({
      accountKey: ACCOUNT,
      model: MODEL,
      instructions,
      input: [...parts.messages],
    });
    expect(text).toContain('ok');
    expect(captured).toHaveLength(1);
    expect(captured[0]?.['instructions']).toBe(instructions);
    expect(captured[0]?.['input']).toEqual([...parts.messages]);
    expect(captured[0]?.['accountKey']).toBe(ACCOUNT);
  });

  it('refuses an unexpected overflow before dispatch', async () => {
    const inferFn = vi.fn(async () => '{}');
    const provider = new ChatGptPlanProvider({ accountKey: ACCOUNT, inferFn });
    (provider as unknown as { isAvailable: () => boolean }).isAvailable = () => true;
    const error = await provider.generateConversation({
      instructions: 'x'.repeat(CHATGPT_PLAN_MAX_INSTRUCTIONS_CHARS + 1),
      messages: [{ role: 'user', content: 'current' }],
    }, { model: MODEL }).catch((caught) => caught);
    expect(error).toMatchObject({
      code: 'PROVIDER_ERROR',
      stage: 'preflight',
      domainCode: 'REQUEST_INVALID',
      submitted: false,
      terminal: true,
    });
    expect(inferFn).not.toHaveBeenCalled();
  });

  it('refuses an unexpected bridge overflow before dispatch', async () => {
    const error = await inferWithChatGptPlan({
      model: MODEL,
      prompt: 'x',
      instructions: 'x'.repeat(CHATGPT_PLAN_MAX_INSTRUCTIONS_CHARS + 1),
    }).catch((caught) => caught);
    expect(error).toMatchObject({
      code: 'PROVIDER_ERROR',
      stage: 'preflight',
      domainCode: 'REQUEST_INVALID',
      submitted: false,
      terminal: true,
    });
  });
});
