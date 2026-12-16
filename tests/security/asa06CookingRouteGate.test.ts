/**
 * ASA-06 — route gate, inert AI-4 boundary and no paid inference on refusal.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateCookingAdjustments } from '../../server/cookingAdjustmentEvaluation';
import { AI_COOKING_ADJUSTMENT_REQUEST_VERSION } from '../../src/core/nutritionV2/aiCookingAdjustment';
import type { AiCapabilities, AiProvider } from '../../src/core/ai/types';

const ROOT = join(__dirname, '..', '..');

describe('ASA-06 cooking route and inert AI-4 boundary', () => {
  it('gates /api/nutrition/evaluate-cooking-adjustments with the existing nutrition AI middleware order', () => {
    const app = readFileSync(join(ROOT, 'server', 'app.ts'), 'utf8');
    const marker = 'app.post("/api/nutrition/evaluate-cooking-adjustments"';
    const at = app.indexOf(marker);
    expect(at).toBeGreaterThan(0);
    const line = app.split('\n').find((entry) => entry.includes(marker)) as string;
    expect(line).toContain('routeCancellationMiddleware');
    expect(line.indexOf('routeCancellationMiddleware')).toBeLessThan(line.indexOf('requireAiAccessToken'));
    expect(line).toContain('requireAiAccessToken');
    expect(line).toContain('requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation")');
    expect(line).toContain('textPricingGuard');
    expect(line).toContain('nutritionInterpretRateLimiter');
    expect(line.indexOf('requireAiAccessToken')).toBeLessThan(line.indexOf('requireNutritionProductFeature'));
    expect(line.indexOf('requireNutritionProductFeature')).toBeLessThan(line.indexOf('textPricingGuard'));
    expect(line.indexOf('textPricingGuard')).toBeLessThan(line.indexOf('nutritionInterpretRateLimiter'));
    const block = app.slice(at, at + 2400);
    expect(block).toContain('Cache-Control", "no-store"');
    expect(block).toContain('evaluateCookingAdjustments');
    expect(block).toContain('parseTextSelectionHeader(req.headers)');
    expect(block).toContain('userSelection,');
    expect(block).toContain('INVALID_COOKING_ADJUSTMENT_REQUEST');
    expect(block).toContain('res.status(400)');
    expect(block).toContain('contract_version: result.contract_version,');
    expect(block).toContain('adjustments: result.adjustments,');
    expect(block).not.toContain('provider_id: result.provider_id');
    expect(block).not.toContain('model_id: result.model_id');
  });

  it('never adds executable numeric authority to the inert AI-4 recipe-context contract', () => {
    const source = readFileSync(join(ROOT, 'src/core/nutritionV2/phase4/recipeContextContract.ts'), 'utf8');
    expect(source).not.toMatch(/aiCookingAdjustment|cookingAdjustment/i);
    expect(source).not.toMatch(/retention_percent/);
    expect(source).not.toMatch(/cooking_adjustment/);
    const wire = readFileSync(join(ROOT, 'src/core/nutritionV2/aiRecipeContextRequest.ts'), 'utf8');
    expect(wire).not.toMatch(/aiCookingAdjustment|cookingAdjustment/i);
    expect(wire).not.toMatch(/retention_percent/);
    expect(wire).not.toMatch(/cooking_adjustment/);
  });

  it('performs zero provider calls for refused/invalid cooking requests', async () => {
    let calls = 0;
    const provider: AiProvider = {
      id: 'p',
      name: 'p',
      capabilities: { reasoning: true, structuredOutput: true, recipeGeneration: false, webSearch: false } satisfies AiCapabilities,
      isAvailable: () => true,
      testConnection: async () => true,
      generate: async () => '',
      generateStructured: async () => {
        calls += 1;
        return {} as never;
      },
    };
    const result = await evaluateCookingAdjustments({
      request_version: AI_COOKING_ADJUSTMENT_REQUEST_VERSION,
      recipe: { ingredients: [{ name: '2 cups canola oil' }] },
      instructions: [{ text: 'Fry.' }],
      targets: [{ line_ref: 'ing:0:invented' }],
      provider_context: 'forged',
    }, { candidates: [{ provider, model: 'm' }], registry: [{ provider, defaultCapabilities: { ...provider.capabilities } }] });
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
  });
});
