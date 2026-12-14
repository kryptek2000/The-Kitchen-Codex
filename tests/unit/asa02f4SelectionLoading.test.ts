/**
 * ASA-02-F4 — selection loading remains a bounded client outcome.
 *
 * No hydration is started, so the selection surface stays loading. The turn must
 * not throw and must not issue a provider request.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import { hydrateAiSelections } from '../../src/application/aiSelection';

describe('ASA-02-F4 selection loading', () => {
  it('returns a controlled outcome and never dispatches', async () => {
    const post = vi.fn(async () => ({
      status: 200,
      ok: true,
      data: { ok: true, kind: 'reply', text: 'must not be used', model_invocations_used: 1, tool_calls_used: 0 },
    }));
    const outcome = await runShisoConversationTurn(
      {
        network: {
          request: async () => ({ status: 200, ok: true, data: {} }),
          get: async () => ({ status: 200, ok: true, data: {} }),
          post,
        } as never,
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
        toolContext: {} as never,
      },
      initialShisoConversation(),
      'hello',
    );
    expect(post).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    expect(String(outcome.status ?? '')).toMatch(/assistant service/i);
  });

  it('freezes a healthy initialized selection across decisions', async () => {
    const gemini = {
      mode: 'user_selected' as const,
      providerId: 'gemini',
      modelId: 'gemini-3.7-flash',
      credentialSource: 'server_environment' as const,
    };
    const deepseek = {
      mode: 'user_selected' as const,
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      credentialSource: 'session_only' as const,
    };
    await hydrateAiSelections({
      get: async () => ({ textAi: gemini, imageAi: { mode: 'server_default' } }),
    } as never);

    const headers: Array<Record<string, string> | undefined> = [];
    const responses = [
      { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_current_recipe', args: {}, model_invocations_used: 1, tool_calls_used: 1 } },
      { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'done', proposals: [], model_invocations_used: 2, tool_calls_used: 1 } },
    ];
    const post = async (_path: string, _body: unknown, options?: { headers?: Record<string, string> }) => {
      headers.push(options?.headers);
      if (headers.length === 1) {
        // A preference change after the objective has begun must not alter the
        // frozen request selection.
        await hydrateAiSelections({
          get: async () => ({ textAi: deepseek, imageAi: { mode: 'server_default' } }),
        } as never);
      }
      return responses.shift()!;
    };
    const outcome = await runShisoConversationTurn(
      {
        network: {
          request: async () => ({ status: 200, ok: true, data: {} }),
          get: async () => ({ status: 200, ok: true, data: {} }),
          post,
        } as never,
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
        toolContext: {} as never,
      },
      initialShisoConversation(),
      'hello',
    );
    expect(outcome.ok).toBe(true);
    expect(headers).toHaveLength(2);
    expect(headers[0]?.['x-kitchen-ai-text-selection']).toBe(headers[1]?.['x-kitchen-ai-text-selection']);
    expect(headers[0]?.['x-kitchen-ai-text-selection']).toContain('"providerId":"gemini"');
  });
});
