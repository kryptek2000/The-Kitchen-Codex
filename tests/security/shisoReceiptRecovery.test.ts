/**
 * ACI-01-F2 — save recovery receipts (socket-independent).
 *
 * These tests exercise `runShisoConversationTurn` end to end against the REAL
 * server turn function, but with an in-process transport and a scripted
 * provider. No HTTP listener, no socket, no credentials, no USDA bundle and no
 * Vault are involved, so the receipt contract is independently reproducible
 * even in a restricted runner.
 *
 * The contract:
 *   - a failed Save is cleared only by a later VERIFIED save (`saved: true`)
 *     of the SAME target, SAME operation and SAME intended working revision;
 *   - a Save for another target, another operation or a later revision never
 *     conceals the earlier failure;
 *   - a no-op Save (`saved: false`) is not persistence and never recovers.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import type { AiCapabilities, AiJsonSchema, AiProvider, AiStructuredOptions } from '../../src/core/ai/types';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import {
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import {
  SHISO_ENDPOINT,
  type ShisoConversationContext,
} from '../../src/core/shiso/protocol';

type ScriptEntry =
  | { readonly kind: 'tool_request'; readonly tool: string; readonly args: Record<string, unknown> }
  | { readonly kind: 'reply'; readonly text: string };

const SAVE_REQUEST: ScriptEntry = {
  kind: 'tool_request',
  tool: 'save_working_recipe',
  args: { tool: 'save_working_recipe' },
};

const EDIT_REQUEST: ScriptEntry = {
  kind: 'tool_request',
  tool: 'apply_ingredient_edits',
  args: {
    tool: 'apply_ingredient_edits',
    edits: [{ line_ref: 'ing:0:egg', new_name: 'large eggs' }],
  },
};

beforeAll(async () => {
  const settings: Pick<SettingsAdapter, 'get'> = { get: async () => null };
  await hydrateAiSelections(settings);
});

function providerFor(
  script: readonly ScriptEntry[],
  onProviderCall?: (index: number) => void,
): { provider: AiProvider; calls: () => number } {
  let index = 0;
  const provider: AiProvider = {
    id: 'gemini',
    name: 'gemini-receipt-test',
    capabilities: {
      reasoning: true,
      structuredOutput: true,
      recipeGeneration: false,
      webSearch: false,
    } as AiCapabilities,
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async () => '',
    generateStructured: async (
      _prompt: string,
      _schema: AiJsonSchema,
      _options?: AiStructuredOptions,
    ) => {
      const current = index;
      index += 1;
      onProviderCall?.(current);
      return script[Math.min(current, script.length - 1)] as never;
    },
  };
  return { provider, calls: () => index };
}

/**
 * An in-process stand-in for `POST /api/shiso/turn`. It calls the same
 * `runShisoTurn` the Express route calls; only authentication, rate limiting
 * and entitlement middleware are omitted because this test is about the
 * browser-side operation ledger, not route admission.
 */
function directNetwork(script: readonly ScriptEntry[], onProviderCall?: (index: number) => void): NetworkAdapter {
  const { provider } = providerFor(script, onProviderCall);
  const registry: RegisteredProvider[] = [{
    provider,
    defaultCapabilities: { ...provider.capabilities } as AiCapabilities,
  }];

  async function dispatch(path: string, body?: unknown) {
    if (path !== SHISO_ENDPOINT) {
      return { status: 404, ok: false, data: { ok: false, code: 'not_found' } };
    }
    const parsed = readShisoTurnRequest(body);
    if (parsed === null) {
      return { status: 400, ok: false, data: { ok: false, code: 'invalid_request' } };
    }
    const result = await runShisoTurn(parsed, { registry, userSelection: null });
    return {
      status: result.ok === true ? 200 : 503,
      ok: result.ok === true,
      data: result,
    };
  }

  return {
    request: (request) => dispatch(request.path, request.body),
    get: (path) => dispatch(path),
    post: (path, body) => dispatch(path, body),
  } as unknown as NetworkAdapter;
}

function contextFor(recipeKey: string): ShisoConversationContext {
  return {
    recipe: { title: 'Receipt fixture', servings: 1, ingredientCount: 1, stepCount: 0 },
    nutrition: {
      available: false,
      summary: null,
      unresolvedCount: 0,
      needsAmountCount: 0,
      needsMatchCount: 0,
      unsavedWorkingReview: false,
    },
    recipeKey,
    sessionIdentity: 'receipt-session',
  } as ShisoConversationContext;
}

function toolContext(overrides: Partial<ShisoToolContext> = {}): ShisoToolContext {
  return {
    session: null,
    recipe: {
      title: 'Receipt fixture',
      servings: 1,
      ingredients: [{ text: '4 eggs', name: 'eggs', line_ref: 'ing:0:egg' }],
      instructions: [],
    },
    nutrition: null,
    ...overrides,
  } as unknown as ShisoToolContext;
}

function appliedEdit() {
  return {
    ok: true,
    applied: [{
      line_ref: 'ing:0:egg',
      before: '4 eggs',
      after: '4 large eggs',
      changes: ['name: "eggs" → "large eggs"'],
    }],
    refused: [],
    summary: 'Applied 1 ingredient change to the UNSAVED working copy.',
    working_unsaved: true,
    note: 'Nothing is written to the Vault until an explicit Save.',
  };
}

describe('ACI-01-F2 — Save recovery is bound to the intended persistence outcome', () => {
  it('clears a failed Save only through a verified save of the same target and revision', async () => {
    let saveCalls = 0;
    const ctx = toolContext({
      saveWorkingRecipe: async () => {
        saveCalls += 1;
        return saveCalls === 1
          ? {
              ok: false,
              saved: false,
              reason_code: 'write_failed',
              message: 'The first Vault write failed.',
            }
          : { ok: true, saved: true, message: 'Saved successfully on retry.' };
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          SAVE_REQUEST,
          SAVE_REQUEST,
          { kind: 'reply', text: 'The retry saved the recipe.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'save my changes',
    );

    expect(outcome.ok).toBe(true);
    expect(saveCalls).toBe(2);
    expect(outcome.message).toBe('The retry saved the recipe.');
    expect(outcome.message).not.toContain('The first Vault write failed.');
    expect(outcome.toolsUsed.filter((tool) => tool === 'save_working_recipe')).toHaveLength(2);
  }, 60000);

  it('does not let a later-revision save erase an earlier failed revision', async () => {
    let saveCalls = 0;
    const ctx = toolContext({
      applyIngredientEdits: async () => appliedEdit(),
      saveWorkingRecipe: async () => {
        saveCalls += 1;
        return saveCalls === 1
          ? {
              ok: false,
              saved: false,
              reason_code: 'write_failed',
              message: 'The original revision was not saved.',
            }
          : { ok: true, saved: true, message: 'Saved the later revision.' };
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          SAVE_REQUEST,
          EDIT_REQUEST,
          SAVE_REQUEST,
          { kind: 'reply', text: 'Everything is saved.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'save my changes',
    );

    expect(outcome.ok).toBe(true);
    expect(saveCalls).toBe(2);
    // The later Save is real and must be reported, but it persisted a DIFFERENT
    // working revision, so the first failure is still outstanding.
    expect(outcome.message).toContain('The original revision was not saved.');
    expect(outcome.message).toContain('Saved the later revision.');
    expect(outcome.message).toContain('partially complete');
    expect(outcome.message).not.toBe('Everything is saved.');
  }, 60000);

  it('does not let a save for another target conceal the failed target', async () => {
    let saveCalls = 0;
    let activeKey = 'recipe-a';
    const ctx = toolContext({
      saveWorkingRecipe: async () => {
        saveCalls += 1;
        return saveCalls === 1
          ? {
              ok: false,
              saved: false,
              reason_code: 'write_failed',
              message: 'Recipe A was not saved.',
            }
          : { ok: true, saved: true, message: 'Recipe B was saved.' };
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork(
          [SAVE_REQUEST, SAVE_REQUEST, { kind: 'reply', text: 'Saved.' }],
          (index) => {
            // The application rebinds the active recipe between tool attempts.
            if (index === 1) activeKey = 'recipe-b';
          },
        ),
        context: {
          ...contextFor('recipe-a'),
          get recipeKey() {
            return activeKey;
          },
        } as ShisoConversationContext,
        toolContext: ctx,
      },
      initialShisoConversation(),
      'save my changes',
    );

    expect(outcome.ok).toBe(true);
    expect(saveCalls).toBe(2);
    expect(outcome.message).toContain('Recipe A was not saved.');
    expect(outcome.message).toContain('Recipe B was saved.');
    expect(outcome.message).not.toBe('Saved.');
  }, 60000);

  it('never treats a no-op Save as persistence or recovery', async () => {
    let saveCalls = 0;
    const ctx = toolContext({
      saveWorkingRecipe: async () => {
        saveCalls += 1;
        return saveCalls === 1
          ? {
              ok: false,
              saved: false,
              reason_code: 'write_failed',
              message: 'The Vault write failed.',
            }
          : { ok: true, saved: false, message: 'There is nothing to save.' };
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          SAVE_REQUEST,
          SAVE_REQUEST,
          { kind: 'reply', text: 'Saved everything to the Vault.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'save my changes',
    );

    expect(outcome.ok).toBe(true);
    expect(saveCalls).toBe(2);
    expect(outcome.message).toContain('The Vault write failed.');
    expect(outcome.message).toContain('There is nothing to save.');
    expect(outcome.message).toContain('(no-op)');
    expect(outcome.message).not.toContain('A successful Vault-save observation was recorded');
    expect(outcome.message).not.toContain('Saved everything to the Vault.');
  }, 60000);
});
