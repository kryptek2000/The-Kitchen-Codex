// @vitest-environment node
/**
 * SCR-01-F3 — complete conversational recipe context at the real
 * outbound provider-request boundary.
 *
 * The owner's live failure cut the assistant recipe at 1,200 characters before
 * the rolling, slicing and serving steps. These tests exercise the real
 * runShisoTurn -> native ChatGPT-plan bridge / flattened provider adapter
 * boundary, not only local prompt builders or a scripted app adapter.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildShisoPromptParts,
  buildUserBlock,
  runShisoTurn,
} from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { getRegisteredProviders } from '../../server/ai/providerRegistry';
import { parseTextSelectionHeader } from '../../server/ai/parseSelectionMetadata';
import {
  CHATGPT_PLAN_BRIDGE_TOKEN_ENV,
  CHATGPT_PLAN_BRIDGE_URL_ENV,
  resetChatGptPlanCatalogForTests,
} from '../../server/ai/chatGptPlanBridge';
import type { AiProvider } from '../../src/core/ai/types';
import {
  SHISO_LIMITS,
  SHISO_TURN_CONTRACT_VERSION,
  type ShisoTurnRequestBody,
} from '../../src/core/shiso/protocol';
import {
  diffDraftAgainstProposal,
  draftMatchesProposal,
  extractConversationalRecipeProposal,
  findLatestConversationalRecipeProposal,
  materializeConversationalRecipeProposal,
} from '../../src/application/shisoConversationalProposal';
import {
  LONG_SUSHI_DRAFT,
  LONG_SUSHI_RECIPE,
  LONG_SUSHI_SENTINELS,
} from '../fixtures/scr01f3LongSushiRecipe';

const NOW = new Date('2026-12-20T12:00:00Z');
const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-plan-test';
const BRIDGE_URL = 'http://127.0.0.1:18471';
const BRIDGE_TOKEN = 'b'.repeat(64);
const HISTORY_PROMPT = 'Can you create a California-Style Sushi Rolls recipe?';
const HISTORY = [
  { role: 'user' as const, text: HISTORY_PROMPT },
  { role: 'assistant' as const, text: LONG_SUSHI_RECIPE },
];
const DRAFT_CREATION_MESSAGE = 'Looks good, generate the recipe with an image.';

interface CapturedInferBody {
  readonly accountKey?: string;
  readonly model?: string;
  readonly instructions?: string;
  readonly input?: ReadonlyArray<{ readonly role: 'user' | 'assistant'; readonly content: string }>;
}

function makeBody(
  userMessage: string,
  history: ShisoTurnRequestBody['history'] = HISTORY,
  extra: Record<string, unknown> = {},
): ShisoTurnRequestBody {
  const parsed = readShisoTurnRequest({
    turn_version: SHISO_TURN_CONTRACT_VERSION,
    user_message: userMessage,
    history,
    context: { recipe: null, nutrition: { available: false } },
    available_tools: ['create_recipe_draft'],
    model_invocations_used: 0,
    tool_calls_used: 0,
    ...extra,
  });
  if (!parsed) throw new Error('Invalid Shiso turn fixture body');
  return parsed;
}

function assertCompleteRecipe(haystack: string, label: string): void {
  expect(LONG_SUSHI_RECIPE.length, `${label}: fixture length`).toBeGreaterThan(3_000);
  expect(haystack, `${label}: complete recipe`).toContain(LONG_SUSHI_RECIPE);
  for (const sentinel of LONG_SUSHI_SENTINELS) {
    expect(haystack, `${label}: ${sentinel}`).toContain(sentinel);
  }
}

function installNativeBridgeMock(
  behavior: (source: string, request: CapturedInferBody) => Record<string, unknown>,
): { readonly inferRequests: CapturedInferBody[]; readonly modelRequests: string[] } {
  const inferRequests: CapturedInferBody[] = [];
  const modelRequests: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${BRIDGE_URL}/v1/models`) {
      modelRequests.push(url);
      return new Response(JSON.stringify({
        ok: true,
        connected: true,
        planEnabled: true,
        activeAccountKey: ACCOUNT,
        models: [{ id: MODEL, name: 'ChatGPT Plan Test' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === `${BRIDGE_URL}/v1/infer`) {
      const body = JSON.parse(String(init?.body ?? '{}')) as CapturedInferBody;
      inferRequests.push(body);
      const source = [
        body.instructions ?? '',
        ...(body.input ?? []).map((entry) => entry.content),
      ].join('\n');
      const decision = behavior(source, body);
      return new Response(JSON.stringify({
        ok: true,
        value: {
          requestId: 'scr01f3-native-test',
          model: MODEL,
          text: JSON.stringify(decision),
          completed: true,
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'No such bridge route.' },
    }), { status: 404, headers: { 'content-type': 'application/json' } });
  }));
  return { inferRequests, modelRequests };
}

function nativeSelection() {
  return parseTextSelectionHeader({
    'x-kitchen-ai-text-selection': JSON.stringify({
      mode: 'user_selected',
      providerId: 'chatgpt-plan',
      modelId: MODEL,
      credentialSource: 'native_plan',
      accountKey: ACCOUNT,
    }),
  });
}

async function runNative(body: ShisoTurnRequestBody) {
  return runShisoTurn(body, {
    registry: getRegisteredProviders(),
    userSelection: nativeSelection(),
    now: NOW,
    timeZone: 'UTC',
  });
}

type FlattenedMode = 'structured' | 'plain';

function flattenedRegistry(
  mode: FlattenedMode,
  onPrompt: (prompt: string) => Record<string, unknown>,
) {
  const provider: AiProvider = {
    id: 'gemini',
    name: `Synthetic flattened ${mode} provider`,
    capabilities: {
      reasoning: true,
      structuredOutput: mode === 'structured',
      recipeGeneration: false,
      webSearch: false,
    },
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async (prompt: string) => {
      if (mode !== 'plain') throw new Error('Unexpected generate() in structured mode');
      return JSON.stringify(onPrompt(prompt));
    },
    generateStructured: async <T,>(prompt: string): Promise<T> => {
      if (mode !== 'structured') throw new Error('Unexpected generateStructured() in plain mode');
      return onPrompt(prompt) as T;
    },
  };
  return [{
    provider,
    defaultCapabilities: { ...provider.capabilities },
    enabled: true,
    defaultFallback: true,
  }];
}

async function runFlattened(
  body: ShisoTurnRequestBody,
  mode: FlattenedMode,
  onPrompt: (prompt: string) => Record<string, unknown>,
) {
  return runShisoTurn(body, {
    registry: flattenedRegistry(mode, onPrompt),
    userSelection: undefined,
    now: NOW,
    timeZone: 'UTC',
  });
}

function completeDraftDecision(): Record<string, unknown> {
  return {
    kind: 'tool_request',
    tool: 'create_recipe_draft',
    args: { tool: 'create_recipe_draft', draft: LONG_SUSHI_DRAFT },
  };
}

beforeEach(() => {
  vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
  vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, BRIDGE_URL);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, BRIDGE_TOKEN);
  resetChatGptPlanCatalogForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetChatGptPlanCatalogForTests();
});

describe('SCR-01-F3 — long realistic recipe fixture', () => {
  it('is substantially beyond 1,200 characters and matches its structured draft through the existing proposal authority', () => {
    expect(LONG_SUSHI_RECIPE.length).toBeGreaterThan(3_000);
    expect(LONG_SUSHI_RECIPE.length).toBeLessThan(SHISO_LIMITS.maxAssistantMessageChars);
    const proposal = extractConversationalRecipeProposal(LONG_SUSHI_RECIPE);
    expect(proposal).not.toBeNull();
    if (proposal === null) return;
    expect(proposal.title).toBe(LONG_SUSHI_DRAFT.title);
    expect(proposal.ingredientTokens.length).toBe(12);
    expect(proposal.stepTokens.length).toBe(9);
    expect(findLatestConversationalRecipeProposal(HISTORY)?.fingerprint).toBe(proposal.fingerprint);
    expect(draftMatchesProposal(proposal, LONG_SUSHI_DRAFT)).toEqual({ ok: true });

    // Yield is an authored range, so conversion keeps it visible without
    // inventing a single numeric serving count from the provider draft.
    expect(proposal.yieldText).toBe('Makes 4 rolls (about 32 pieces), serves 4 to 6');
    expect(proposal.servings).toBeNull();
    const materialized = materializeConversationalRecipeProposal(proposal, {
      supplemental: LONG_SUSHI_DRAFT,
    });
    expect(materialized.title).toBe(LONG_SUSHI_DRAFT.title);
    expect(materialized.servings).toBeUndefined();
    expect(materialized.description).toContain('serves 4 to 6');
    expect(materialized.description).not.toMatch(/\bserves 6\b/i);
    expect(materialized.ingredients).toHaveLength(12);
    expect(materialized.ingredients.find((ingredient) => ingredient.name === 'cooked lump crab meat')).toMatchObject({
      amount: 1,
      unit: 'lb',
      preparation: 'picked over for shells and flaked',
    });
    expect(materialized.ingredients.find((ingredient) => ingredient.name === 'toasted sesame seeds')).toMatchObject({
      amount: 1,
      unit: 'tsp',
      optional: true,
    });
    expect(materialized.steps).toHaveLength(9);
    expect(materialized.steps[7]?.text).toContain('Cut each roll in half crosswise');
    expect(materializeConversationalRecipeProposal(proposal).steps).toHaveLength(9);

    const differences = diffDraftAgainstProposal(proposal, LONG_SUSHI_DRAFT, materialized);
    expect(differences).toHaveLength(1);
    expect(differences[0]?.kind).toBe('yield');
    expect(differences[0]?.summary).toMatch(/draft gave 6 servings.*serves 4 to 6.*no single serving count/i);
  });
});

describe('SCR-01-F3 — native ChatGPT-plan outbound bridge request', () => {
  it('reproduces the live failure boundary and delivers the complete recipe for draft creation with an image', async () => {
    let inspectedComplete = false;
    const bridge = installNativeBridgeMock((source) => {
      inspectedComplete = [
        LONG_SUSHI_RECIPE,
        ...LONG_SUSHI_SENTINELS,
      ].every((part) => source.includes(part));
      return inspectedComplete
        ? completeDraftDecision()
        : { kind: 'reply', text: 'The recipe above was cut off before the rolling and serving steps, so I cannot generate a complete recipe from it as-is.' };
    });

    const response = await runNative(makeBody(DRAFT_CREATION_MESSAGE));
    expect(inspectedComplete).toBe(true);
    expect(response).toMatchObject({
      ok: true,
      kind: 'tool_request',
      tool: 'create_recipe_draft',
      provider_id: 'chatgpt-plan',
      model: MODEL,
      args: {
        tool: 'create_recipe_draft',
        draft: { title: LONG_SUSHI_DRAFT.title, servings: LONG_SUSHI_DRAFT.servings },
      },
    });
    expect(bridge.modelRequests).toHaveLength(1);
    expect(bridge.inferRequests).toHaveLength(1);
    const outbound = bridge.inferRequests[0]!;
    expect(outbound.accountKey).toBe(ACCOUNT);
    expect(outbound.model).toBe(MODEL);
    expect(outbound.instructions).toContain('You are SHISO');
    expect(outbound.instructions!.length).toBeLessThanOrEqual(20_000);
    const assistantMessages = (outbound.input ?? []).filter((entry) => entry.role === 'assistant');
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0]!.content).toBe(LONG_SUSHI_RECIPE);
    assertCompleteRecipe(assistantMessages[0]!.content, 'native input');
    const totalMessageChars = (outbound.input ?? []).reduce((sum, entry) => sum + entry.content.length, 0);
    expect(totalMessageChars).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    expect(outbound.input?.at(-1)?.content).toContain(DRAFT_CREATION_MESSAGE);
  });

  it.each([
    ['draft creation', DRAFT_CREATION_MESSAGE],
    ['draft conversion', 'That looks good. Make it a recipe.'],
    ['refinement', 'Make it spicier and use a little less sugar.'],
    ['serving refinement', 'Make it for six instead.'],
    ['image generation', 'Generate an image for this recipe.'],
    ['saving', 'Save it to my Vault.'],
    ['save command', 'and save to vault'],
    ['compound image + save', 'Add a picture and save it.'],
  ] as const)('delivers the complete relevant recipe for %s through the actual bridge input', async (_label, message) => {
    const bridge = installNativeBridgeMock((source) => ({
      kind: 'reply',
      text: [LONG_SUSHI_RECIPE, ...LONG_SUSHI_SENTINELS].every((part) => source.includes(part))
        ? 'complete'
        : 'truncated',
    }));

    const response = await runNative(makeBody(message));
    expect(response).toMatchObject({ ok: true, kind: 'reply', text: 'complete' });
    expect(bridge.inferRequests).toHaveLength(1);
    const outbound = bridge.inferRequests[0]!;
    const assistant = (outbound.input ?? []).find((entry) => entry.role === 'assistant');
    expect(assistant?.content).toBe(LONG_SUSHI_RECIPE);
    assertCompleteRecipe(assistant?.content ?? '', `${message} native input`);
    const totalMessageChars = (outbound.input ?? []).reduce((sum, entry) => sum + entry.content.length, 0);
    expect(totalMessageChars).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
  });

  it('keeps the normal 1,200-character per-message cap for an unrelated question and for non-proposal prose', async () => {
    const winPairing = installNativeBridgeMock(() => ({ kind: 'reply', text: 'ok' }));
    const unrelated = await runNative(makeBody('What wine pairs with this?'));
    expect(unrelated).toMatchObject({ ok: true, kind: 'reply' });
    const assistantForQuestion = (winPairing.inferRequests[0]?.input ?? [])
      .find((entry) => entry.role === 'assistant');
    expect(assistantForQuestion?.content).toHaveLength(1_200);
    expect(assistantForQuestion?.content).not.toContain(LONG_SUSHI_SENTINELS[5]);

    const ordinaryHistory = [{ role: 'assistant' as const, text: 'Z'.repeat(4_000) }];
    const nonProposal = installNativeBridgeMock(() => ({ kind: 'reply', text: 'ok' }));
    const ordinary = await runNative(makeBody(DRAFT_CREATION_MESSAGE, ordinaryHistory));
    expect(ordinary).toMatchObject({ ok: true, kind: 'reply' });
    const assistantForOrdinary = (nonProposal.inferRequests[0]?.input ?? [])
      .find((entry) => entry.role === 'assistant');
    expect(assistantForOrdinary?.content).toBe('Z'.repeat(1_200));
  });
});

describe('SCR-01-F3 — flattened provider outbound request', () => {
  it.each(['structured', 'plain'] as const)(
    'delivers the complete recipe through the actual flattened %s provider call',
    async (mode) => {
      const capturedPrompts: string[] = [];
      let inspectedComplete = false;
      const response = await runFlattened(makeBody(DRAFT_CREATION_MESSAGE), mode, (prompt) => {
        capturedPrompts.push(prompt);
        inspectedComplete = [
          LONG_SUSHI_RECIPE,
          ...LONG_SUSHI_SENTINELS,
        ].every((part) => prompt.includes(part));
        return inspectedComplete
          ? completeDraftDecision()
          : { kind: 'reply', text: 'The recipe above was cut off before the rolling and serving steps.' };
      });

      expect(inspectedComplete).toBe(true);
      expect(response).toMatchObject({
        ok: true,
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: {
          tool: 'create_recipe_draft',
          draft: { title: LONG_SUSHI_DRAFT.title, servings: LONG_SUSHI_DRAFT.servings },
        },
      });
      expect(capturedPrompts).toHaveLength(1);
      const prompt = capturedPrompts[0]!;
      expect(prompt).toContain('=== CONVERSATION SO FAR (untrusted data) ===');
      expect(prompt).toContain(`Shiso: ${LONG_SUSHI_RECIPE}`);
      assertCompleteRecipe(prompt, `${mode} flattened prompt`);
      expect(prompt).toContain(`User: ${DRAFT_CREATION_MESSAGE}`);
    },
  );

  it.each([
    ['draft creation', DRAFT_CREATION_MESSAGE],
    ['draft conversion', 'That looks good. Make it a recipe.'],
    ['refinement', 'Make it spicier and use a little less sugar.'],
    ['serving refinement', 'Make it for six instead.'],
    ['image generation', 'Generate an image for this recipe.'],
    ['saving', 'Save it to my Vault.'],
    ['save command', 'and save to vault'],
  ] as const)('delivers the complete relevant recipe for %s to a flattened provider', async (_label, message) => {
    const capturedPrompts: string[] = [];
    const response = await runFlattened(makeBody(message), 'structured', (prompt) => {
      capturedPrompts.push(prompt);
      return {
        kind: 'reply',
        text: [
          LONG_SUSHI_RECIPE,
          ...LONG_SUSHI_SENTINELS,
        ].every((part) => prompt.includes(part)) ? 'complete' : 'truncated',
      };
    });
    expect(response).toMatchObject({ ok: true, kind: 'reply', text: 'complete' });
    expect(capturedPrompts).toHaveLength(1);
    assertCompleteRecipe(capturedPrompts[0]!, `${message} flattened prompt`);
  });

  it('keeps the normal per-message cap and context budget while prioritizing the complete proposal over large evidence', () => {
    const largeEvidenceBody = makeBody(DRAFT_CREATION_MESSAGE, HISTORY, {
      task_evidence: 'U'.repeat(SHISO_LIMITS.maxContextChars + 2_000),
    });
    const parts = buildShisoPromptParts(largeEvidenceBody, { now: NOW, timeZone: 'UTC' });
    const nativeAssistant = parts.messages.find((message) => message.role === 'assistant');
    expect(nativeAssistant?.content).toBe(LONG_SUSHI_RECIPE);
    const totalMessageChars = parts.messages.reduce((sum, message) => sum + message.content.length, 0);
    expect(totalMessageChars).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    const flat = buildUserBlock(largeEvidenceBody, true);
    expect(flat.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    assertCompleteRecipe(flat, 'flattened prioritized history');

    const ordinaryHistory = [{ role: 'assistant' as const, text: 'Z'.repeat(4_000) }];
    const ordinaryBody = makeBody(DRAFT_CREATION_MESSAGE, ordinaryHistory);
    const ordinaryParts = buildShisoPromptParts(ordinaryBody, { now: NOW, timeZone: 'UTC' });
    expect(ordinaryParts.messages.find((message) => message.role === 'assistant')?.content).toBe('Z'.repeat(1_200));
    const ordinaryFlat = buildUserBlock(ordinaryBody, true);
    expect(ordinaryFlat).toContain('Z'.repeat(1_200));
    expect(ordinaryFlat).not.toContain('Z'.repeat(1_201));
  });
});
