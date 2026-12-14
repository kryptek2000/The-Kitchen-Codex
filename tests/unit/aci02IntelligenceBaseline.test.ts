import { describe, expect, it } from 'vitest';
import {
  ACI02_EVALUATION_SCENARIOS,
  ACI02_SCENARIO_CATEGORIES,
} from '../../scripts/aci02/scenarios';
import { buildEvaluationTurn } from '../../scripts/aci02/evaluate-shiso-intelligence';
import {
  SHISO_CORE_PROMPT,
  SHISO_CRAFT_CORE_PROMPT,
  SHISO_KITCHEN_MODULE,
  SHISO_NUTRITION_MODULE,
  SHISO_SYSTEM_PROMPT,
  buildShisoSystemPrompt,
} from '../../server/shiso/conversationTurn';
import type { ShisoTurnRequestBody } from '../../src/core/shiso/protocol';

function turnBody(): ShisoTurnRequestBody {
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
  } as ShisoTurnRequestBody;
}

describe('ACI-02A intelligence baseline', () => {
  it('covers the required scenario categories, held-out paraphrases and compound work', () => {
    expect(ACI02_EVALUATION_SCENARIOS.length).toBeGreaterThanOrEqual(15);
    expect(ACI02_EVALUATION_SCENARIOS.length).toBeLessThanOrEqual(25);
    const ids = new Set(ACI02_EVALUATION_SCENARIOS.map((scenario) => scenario.id));
    expect(ids.size).toBe(ACI02_EVALUATION_SCENARIOS.length);
    for (const category of ACI02_SCENARIO_CATEGORIES) {
      expect(ACI02_EVALUATION_SCENARIOS.some((scenario) => scenario.category === category)).toBe(true);
    }
    expect(ACI02_EVALUATION_SCENARIOS.filter((scenario) => scenario.heldOut === true).length).toBeGreaterThan(0);
    expect(ACI02_EVALUATION_SCENARIOS.filter((scenario) => scenario.compound === true).length).toBeGreaterThan(0);
  });

  it('submits a contextual follow-up as a genuine second conversational turn', () => {
    const scenario = ACI02_EVALUATION_SCENARIOS.find((entry) => entry.followUp !== undefined);
    expect(scenario).toBeDefined();
    const first = buildEvaluationTurn(scenario!, 0);
    const second = buildEvaluationTurn(scenario!, 1, 'First answer');
    expect(first?.user_message).toBe(scenario!.userMessage);
    expect(second?.user_message).toBe(scenario!.followUp);
    expect(second?.history).toEqual([
      { role: 'user', text: scenario!.userMessage },
      { role: 'assistant', text: 'First answer' },
    ]);
    const noFollowUp = ACI02_EVALUATION_SCENARIOS.find((entry) => entry.followUp === undefined);
    expect(noFollowUp).toBeDefined();
    expect(buildEvaluationTurn(noFollowUp!, 1, 'First answer')).toBeNull();
  });

  it('records the three prompt variants without losing the always-on authority core', () => {
    expect(SHISO_CRAFT_CORE_PROMPT.length).toBeGreaterThan(SHISO_CORE_PROMPT.length);
    expect(SHISO_CRAFT_CORE_PROMPT.length).toBeLessThan(SHISO_SYSTEM_PROMPT.length / 2);
    expect(SHISO_CRAFT_CORE_PROMPT).toContain('CULINARY CRAFT');
    expect(SHISO_CRAFT_CORE_PROMPT).toContain('RECIPE DEVELOPMENT');
    expect(SHISO_CRAFT_CORE_PROMPT).toContain('AUTHORITY SEPARATION');
    expect(SHISO_CRAFT_CORE_PROMPT).toContain('Never infer allergies');
    expect(SHISO_CRAFT_CORE_PROMPT).toContain('Avoid help-desk phrasing');
    expect(SHISO_CRAFT_CORE_PROMPT).toContain('tool/schema narration');
    expect(SHISO_KITCHEN_MODULE).toContain('active grant');
    expect(SHISO_KITCHEN_MODULE).toContain('Never claim a grant exists');
    expect(buildShisoSystemPrompt(turnBody())).toContain('You are SHISO, the Master Culinary Companion');
    expect(buildShisoSystemPrompt(turnBody(), 'compact')).toContain('You are SHISO, the Master Culinary Companion');
    expect(buildShisoSystemPrompt(turnBody(), 'legacy')).toBe(SHISO_SYSTEM_PROMPT);
  });

  it('keeps nutrition instructions additive when the context needs them', () => {
    const body = turnBody();
    const nutritionBody = {
      ...body,
      context: {
        ...body.context,
        nutrition: {
          ...body.context.nutrition,
          available: true,
          summary: 'review open',
          unresolvedCount: 1,
        },
      },
    } as ShisoTurnRequestBody;
    const prompt = buildShisoSystemPrompt(nutritionBody);
    expect(prompt).toContain('You are SHISO, the Master Culinary Companion');
    // ASA-03: a nutrition-shaped context alone does not inject the module.
    expect(prompt).not.toContain(SHISO_NUTRITION_MODULE);
    expect(prompt).toContain('get_nutrition_review');

    const observed = buildShisoSystemPrompt({
      ...nutritionBody,
      observation: { ok: true, tool: 'get_nutrition_review', summary: 'review', data: {} } as never,
    });
    expect(observed).toContain(SHISO_NUTRITION_MODULE);
    expect(observed).toContain('CANONICAL NUTRITION TOTALS');
  });
});
