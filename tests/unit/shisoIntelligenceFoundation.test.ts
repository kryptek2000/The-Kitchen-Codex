/**
 * ACI-01-F2 / ACI-02 first slice — intelligence foundation.
 *
 * Focused, offline tests for:
 *   - the compact always-on culinary core vs. context-selected nutrition module;
 *   - the general dimensional guard that stops count/yield inference on an
 *     explicitly volume/mass-authored ingredient.
 */
import { describe, expect, it } from 'vitest';
import {
  SHISO_CORE_PROMPT,
  SHISO_CRAFT_CORE_PROMPT,
  SHISO_SYSTEM_PROMPT,
  SHISO_NUTRITION_MODULE,
  buildShisoSystemPrompt,
} from '../../server/shiso/conversationTurn';
import { deriveCountRequirement } from '../../src/core/nutritionV2/calculation/countPortion';
import type { ShisoTurnRequestBody } from '../../src/core/shiso/protocol';

function turnBody(overrides: Partial<ShisoTurnRequestBody> = {}): ShisoTurnRequestBody {
  return {
    turn_version: 'shiso_turn_request_v1',
    user_message: 'How do I keep a roast chicken moist?',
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
    ...overrides,
  } as ShisoTurnRequestBody;
}

describe('SHISO intelligence foundation — prompt selection', () => {
  it('uses the richer culinary craft core by default when there is no nutrition context', () => {
    const prompt = buildShisoSystemPrompt(turnBody());
    expect(prompt).toContain('You are SHISO, the Master Culinary Companion');
    expect(prompt).toContain('CAPABILITY CONTRACTS');
    expect(prompt).not.toContain('CANONICAL NUTRITION TOTALS');
    expect(prompt.length).toBeLessThan(SHISO_SYSTEM_PROMPT.length);
    expect(prompt).toContain('Culinary knowledge, judgment and ordinary cooking advice');
    expect(prompt).toContain('OBJECTIVE COMPLETION');
    expect(prompt).toContain('use bounded discovery');
    expect(prompt).toContain('materially different search');
    expect(prompt).toContain('Reserve the final permitted model call for synthesis');
    expect(prompt).toContain('CULINARY CRAFT');
    expect(prompt).toContain('Cook by cues as well as clocks');
    expect(prompt).toContain('RECIPE DEVELOPMENT');
  });

  it('keeps the compact core available for controlled comparison', () => {
    const compact = buildShisoSystemPrompt(turnBody(), 'compact');
    expect(compact).toContain('You are SHISO, the Master Culinary Companion');
    expect(compact).toContain('CAPABILITY CONTRACTS');
    expect(compact).not.toContain('CULINARY CRAFT');
    expect(compact).not.toContain('CAPABILITY INDEX');
  });

  it('keeps the culinary core present across entering, discovering, continuing and returning', () => {
    const entering = buildShisoSystemPrompt(turnBody({
      context: {
        recipe: null,
        nutrition: {
          available: true,
          summary: 'review open',
          unresolvedCount: 1,
          needsAmountCount: 1,
          needsMatchCount: 0,
          unsavedWorkingReview: true,
        },
        recipeKey: 'k',
        sessionIdentity: 's',
      },
    }));
    expect(entering).toContain('CULINARY CRAFT');
    // ASA-03: an open review alone no longer injects the full operational module.
    expect(entering).not.toContain(SHISO_NUTRITION_MODULE);
    expect(entering).toContain('get_nutrition_review');
    expect(entering).not.toContain('You are Shiso, the kitchen companion inside The Kitchen Codex.');

    const discovered = buildShisoSystemPrompt(turnBody({
      observation: { ok: true, tool: 'search_usda_foods', summary: 'results', data: {} } as never,
    }));
    expect(discovered).toContain('CULINARY CRAFT');
    expect(discovered).toContain(SHISO_NUTRITION_MODULE);

    const continuing = buildShisoSystemPrompt(turnBody({
      collected: [{ tool: 'get_nutrition_review', ok: true, summary: 'review' }] as never,
    }));
    expect(continuing).toContain('CULINARY CRAFT');
    expect(continuing).toContain(SHISO_NUTRITION_MODULE);

    const returning = buildShisoSystemPrompt(turnBody({
      user_message: 'Now tell me how to keep the chicken moist.',
    }));
    expect(returning).toContain('CULINARY CRAFT');
    expect(returning).not.toContain('NUTRITION CAPABILITY MODULE');
  });

  it('publishes the actual per-turn capability availability before first use', () => {
    const prompt = buildShisoSystemPrompt(turnBody({
      available_tools: ['get_vault_index', 'get_vault_status', 'get_current_recipe'],
    }));
    expect(prompt).toContain('CAPABILITY CONTRACTS');
    expect(prompt).toContain('get_vault_index {offset?, limit?}');
    expect(prompt).toContain('Available now: get_vault_index, get_vault_status, get_current_recipe.');
    expect(prompt).toContain('Not mounted now:');
  });

  it('loads the nutrition capability module when the application context is nutrition', () => {
    const available = buildShisoSystemPrompt(turnBody({
      context: {
        recipe: null,
        nutrition: {
          available: true,
          summary: 'review open',
          unresolvedCount: 1,
          needsAmountCount: 1,
          needsMatchCount: 0,
          unsavedWorkingReview: true,
        },
        recipeKey: 'k',
        sessionIdentity: 's',
      },
    }));
    expect(available).toContain('CULINARY CRAFT');
    expect(available).not.toContain(SHISO_NUTRITION_MODULE);
    expect(available).toContain('get_nutrition_review');

    const observed = buildShisoSystemPrompt(turnBody({
      observation: {
        ok: true,
        tool: 'get_nutrition_review',
        summary: 'review',
        data: {},
      } as never,
    }));
    expect(observed).toContain('CULINARY CRAFT');
    expect(observed).toContain(SHISO_NUTRITION_MODULE);
    expect(observed).toContain('A count or yield portion is never compatible');
  });
});

describe('SHISO intelligence foundation — dimensional count guard', () => {
  it('never infers a yield count for an explicitly volume-authored citrus juice', () => {
    expect(deriveCountRequirement(2, 'tsp', ['lime', 'juice'], [])).toBeNull();
    expect(deriveCountRequirement(2, 'cups', ['lime', 'juice'], [])).toBeNull();
    expect(deriveCountRequirement(2, 'oz', ['lime', 'juice'], [])).toBeNull();
    expect(deriveCountRequirement(2, 'tbsp', ['olive', 'oil'], [])).toBeNull();
  });

  it('still derives a real authored count when the line is actually a count', () => {
    expect(deriveCountRequirement(2, null, ['lime', 'juice'], [])).toEqual({
      amount: 2,
      unit: 'yield',
      size: null,
    });
    expect(deriveCountRequirement(2, 'cloves', ['garlic'], [])).toEqual({
      amount: 2,
      unit: 'clove',
      size: null,
    });
  });
});
