import { describe, expect, it, afterEach } from 'vitest';
import type { NetworkAdapter, NetworkResponse } from '../../src/application/adapters/NetworkAdapter';
import type { AiCapabilities, AiJsonSchema, AiProvider, AiStructuredOptions } from '../../server/ai/types';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';
import {
  measurementPreferencePromptBlock,
  parseExplicitMeasurementPreference,
  resolveGenerationMeasurementPreference,
} from '../../src/core/measurementPreference';
import {
  MEASUREMENT_PREFERENCE_SETTINGS_KEY,
  loadMeasurementPreference,
  saveMeasurementPreference,
} from '../../src/application/measurementPreference';
import {
  buildCreateRecipeRequest,
  requestGeneratedRecipe,
} from '../../src/utils/createForMe';
import {
  buildCreateRecipePrompt,
  generateRecipeDraftOnServer,
  validateCreateRecipeRequest,
} from '../../server/createRecipe';
import { buildShisoPromptParts } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { SHISO_TURN_CONTRACT_VERSION } from '../../src/core/shiso/protocol';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';

const DRAFT: GeneratedRecipeDraft = {
  title: 'Lemon Garlic Pasta',
  ingredients: [{ amount: 200, unit: 'g', name: 'spaghetti' }],
  steps: [{ text: 'Boil the pasta until al dente.' }],
};

function memorySettings() {
  const values = new Map<string, unknown>();
  return {
    values,
    settings: {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
    },
  };
}

afterEach(() => {
  // Keep test isolation explicit; no module-level mutable preference state is used.
});

describe('UI-04-F1 measurement preference resolution', () => {
  it('normalizes and persists the explicit preference values through SettingsAdapter', async () => {
    const { values, settings } = memorySettings();
    expect(await loadMeasurementPreference(settings)).toBe('none');
    await saveMeasurementPreference(settings, 'metric');
    expect(values.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBe('metric');
    expect(await loadMeasurementPreference(settings)).toBe('metric');
    await saveMeasurementPreference(settings, 'us_customary');
    expect(await loadMeasurementPreference(settings)).toBe('us_customary');
    await saveMeasurementPreference(settings, 'none');
    expect(await loadMeasurementPreference(settings)).toBe('none');
    values.set(MEASUREMENT_PREFERENCE_SETTINGS_KEY, 'invalid-value');
    expect(await loadMeasurementPreference(settings)).toBe('none');
  });

  it('recognizes explicit system requests while ignoring ordinary recipe prose', () => {
    expect(parseExplicitMeasurementPreference('Create a lemon pasta recipe')).toBeNull();
    expect(parseExplicitMeasurementPreference('Use metric measurements for this recipe')).toBe('metric');
    expect(parseExplicitMeasurementPreference('Use US customary measurements.')).toBe('us_customary');
    expect(parseExplicitMeasurementPreference('Convert it to metric.')).toBe('metric');
    expect(parseExplicitMeasurementPreference('Write this recipe in cups and Fahrenheit.')).toBe('us_customary');
    expect(parseExplicitMeasurementPreference('Give it to me in grams and Celsius')).toBe('metric');
    expect(parseExplicitMeasurementPreference('Give it to me in cups and ounces with Fahrenheit temperatures')).toBe('us_customary');
    expect(parseExplicitMeasurementPreference('Convert it to metric, not cups')).toBe('metric');
    expect(parseExplicitMeasurementPreference('Make a pound cake recipe')).toBeNull();
    expect(parseExplicitMeasurementPreference('Use grams and cups')).toBeNull();
    expect(parseExplicitMeasurementPreference("Don't use cups and Fahrenheit")).toBeNull();
    expect(parseExplicitMeasurementPreference("Don't use metric measurements, use cups.")).toBe('us_customary');
  });

  it('never treats incidental ingredient quantities or temperatures as an override request', () => {
    for (const message of [
      'Make a cake with 2 cups flour and 1 cup milk.',
      'Make a cake with 200 g flour and 250 ml milk.',
      'Create a recipe with 2 cups flour and 1 cup milk.',
      'Make a cake using 2 cups flour and 1 cup milk.',
      'Use 2 cups of flour in this recipe.',
      'Give me the recipe with 2 pounds of chicken.',
      'Make a recipe with 450 g flour.',
      'Bake at 350°F for 20 minutes.',
      'Cook at 180°C until golden.',
      'Write this recipe with 2 cups flour.',
      'Use cups of flour.',
      'Make a cake using cups of flour.',
      'Convert 2 cups flour to grams.',
      'Make a cake in a cup.',
    ]) {
      expect(parseExplicitMeasurementPreference(message), message).toBeNull();
    }
  });

  it('applies stored preference to new recipes only and lets explicit requests override it', () => {
    expect(resolveGenerationMeasurementPreference({
      stored: 'metric',
      requestText: 'Make a lemony pasta',
      isRefinement: false,
    })).toBe('metric');
    expect(resolveGenerationMeasurementPreference({
      stored: 'metric',
      requestText: 'Make a lemony pasta using cups and Fahrenheit',
      isRefinement: false,
    })).toBe('us_customary');
    expect(resolveGenerationMeasurementPreference({
      stored: 'metric',
      requestText: 'Make a cake with 2 cups flour and 1 cup milk.',
      isRefinement: false,
    })).toBe('metric');
    expect(resolveGenerationMeasurementPreference({
      stored: 'us_customary',
      requestText: 'Make a cake with 200 g flour and 250 ml milk.',
      isRefinement: false,
    })).toBe('us_customary');
    expect(resolveGenerationMeasurementPreference({
      stored: 'none',
      requestText: 'Make a cake with 200 g flour and 250 ml milk.',
      isRefinement: false,
    })).toBeNull();
    expect(resolveGenerationMeasurementPreference({
      stored: 'metric',
      requestText: 'Make it spicy',
      isRefinement: true,
    })).toBeNull();
    expect(resolveGenerationMeasurementPreference({
      stored: 'metric',
      requestText: 'Make it spicy and give me cups',
      isRefinement: true,
    })).toBe('us_customary');
    expect(resolveGenerationMeasurementPreference({
      stored: 'none',
      requestText: 'Make a lemony pasta',
      isRefinement: false,
    })).toBeNull();
  });

  it('builds practical provider prompt blocks for both systems without fabricated conversions', () => {
    const us = measurementPreferencePromptBlock('us_customary');
    expect(us).toContain('pounds and ounces');
    expect(us).toContain('cups, teaspoons, tablespoons and fluid ounces');
    expect(us).toContain('Fahrenheit');
    const metric = measurementPreferencePromptBlock('metric');
    expect(metric).toContain('kilograms and grams');
    expect(metric).toContain('milliliters and liters');
    expect(metric).toContain('Celsius');
    for (const block of [us, metric]) {
      expect(block).toMatch(/false precision/i);
      expect(block).toMatch(/weight-to-volume/i);
      expect(block).toMatch(/count|household/i);
      expect(block).toContain('only to newly generated recipe content');
      expect(block).toContain('Never convert or rewrite an existing Vault recipe');
      expect(block).toContain('existing unsaved working draft');
      expect(block).toContain('explicitly requests a conversion');
    }
  });
});

describe('UI-04-F1 provider-bound generation contracts', () => {
  it('validates the request field and propagates it into the actual structured provider prompt', async () => {
    expect(validateCreateRecipeRequest({ prompt: 'dinner', measurementPreference: 'metric' }).ok).toBe(true);
    expect(validateCreateRecipeRequest({ prompt: 'dinner', measurementPreference: 'us_customary' }).ok).toBe(true);
    expect(validateCreateRecipeRequest({ prompt: 'dinner', measurementPreference: 'none' }).ok).toBe(true);
    expect(validateCreateRecipeRequest({ prompt: 'dinner', measurementPreference: 'kelvin' }).ok).toBe(false);

    const metricPrompt = buildCreateRecipePrompt({ prompt: 'Make a lemony pasta', measurementPreference: 'metric' });
    expect(metricPrompt).toContain('MEASUREMENT PREFERENCE — METRIC');
    expect(metricPrompt).toContain('kilograms and grams');
    expect(metricPrompt).toContain('milliliters and liters');
    expect(metricPrompt).toContain('Celsius');
    const usPrompt = buildCreateRecipePrompt({ prompt: 'Make a lemony pasta', measurementPreference: 'us_customary' });
    expect(usPrompt).toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(usPrompt).toContain('pounds and ounces');
    expect(usPrompt).toContain('cups, teaspoons, tablespoons and fluid ounces');
    expect(usPrompt).toContain('Fahrenheit');
    const nonePrompt = buildCreateRecipePrompt({ prompt: 'Make a lemony pasta', measurementPreference: 'none' });
    expect(nonePrompt).not.toContain('MEASUREMENT PREFERENCE');

    // Explicit request overrides the stored preference in the actual server prompt.
    const overridePrompt = buildCreateRecipePrompt({
      prompt: 'Make a lemony pasta in cups and Fahrenheit',
      measurementPreference: 'metric',
    });
    expect(overridePrompt).toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(overridePrompt).not.toContain('MEASUREMENT PREFERENCE — METRIC');

    // Refining an existing draft keeps its measurements unless the owner asks to change them.
    const refinementPrompt = buildCreateRecipePrompt({
      prompt: 'Make it spicier',
      measurementPreference: 'metric',
      currentDraft: DRAFT,
    });
    expect(refinementPrompt).not.toContain('MEASUREMENT PREFERENCE');
    const explicitRefinementPrompt = buildCreateRecipePrompt({
      prompt: 'Make it spicier and convert it to metric',
      measurementPreference: 'us_customary',
      currentDraft: DRAFT,
    });
    expect(explicitRefinementPrompt).toContain('MEASUREMENT PREFERENCE — METRIC');

    let capturedPrompt = '';
    const provider: AiProvider = {
      id: 'gemini',
      name: 'fixture-provider',
      capabilities: { reasoning: true, structuredOutput: true, recipeGeneration: true, webSearch: false } as AiCapabilities,
      isAvailable: () => true,
      testConnection: async () => true,
      generate: async () => '',
      generateStructured: async <T,>(prompt: string, _schema: AiJsonSchema, _options: AiStructuredOptions): Promise<T> => {
        capturedPrompt = prompt;
        return DRAFT as unknown as T;
      },
    };
    const registry: RegisteredProvider[] = [{
      provider,
      defaultCapabilities: { ...provider.capabilities },
      enabled: true,
    }];
    const result = await generateRecipeDraftOnServer(
      { prompt: 'Make a lemony pasta', measurementPreference: 'metric' },
      { registry, candidates: [{ provider, model: 'fixture-model' }] },
    );
    expect(capturedPrompt).toContain('MEASUREMENT PREFERENCE — METRIC');
    expect(capturedPrompt).toContain('Celsius');
    expect(result.draft.title).toBe('Lemon Garlic Pasta');
  });

  it('keeps the stored system at actual structured and SHISO prompt boundaries when requests contain incidental quantities', async () => {
    const metricPrompt = buildCreateRecipePrompt({
      prompt: 'Make a cake with 2 cups flour and 1 cup milk.',
      measurementPreference: 'metric',
    });
    expect(metricPrompt).toContain('MEASUREMENT PREFERENCE — METRIC');
    expect(metricPrompt).not.toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    const usPrompt = buildCreateRecipePrompt({
      prompt: 'Make a cake with 200 g flour and 250 ml milk.',
      measurementPreference: 'us_customary',
    });
    expect(usPrompt).toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(usPrompt).not.toContain('MEASUREMENT PREFERENCE — METRIC');

    const capturedPrompts: string[] = [];
    const provider: AiProvider = {
      id: 'gemini',
      name: 'fixture-provider',
      capabilities: { reasoning: true, structuredOutput: true, recipeGeneration: true, webSearch: false } as AiCapabilities,
      isAvailable: () => true,
      testConnection: async () => true,
      generate: async () => '',
      generateStructured: async <T,>(prompt: string, _schema: AiJsonSchema, _options: AiStructuredOptions): Promise<T> => {
        capturedPrompts.push(prompt);
        return DRAFT as unknown as T;
      },
    };
    const registry: RegisteredProvider[] = [{
      provider,
      defaultCapabilities: { ...provider.capabilities },
      enabled: true,
    }];
    await generateRecipeDraftOnServer(
      { prompt: 'Make a cake with 2 cups flour and 1 cup milk.', measurementPreference: 'metric' },
      { registry, candidates: [{ provider, model: 'fixture-model' }] },
    );
    await generateRecipeDraftOnServer(
      { prompt: 'Make a cake with 200 g flour and 250 ml milk.', measurementPreference: 'us_customary' },
      { registry, candidates: [{ provider, model: 'fixture-model' }] },
    );
    expect(capturedPrompts[0]).toContain('MEASUREMENT PREFERENCE — METRIC');
    expect(capturedPrompts[0]).not.toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(capturedPrompts[1]).toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(capturedPrompts[1]).not.toContain('MEASUREMENT PREFERENCE — METRIC');

    const base = {
      turn_version: SHISO_TURN_CONTRACT_VERSION,
      history: [],
      available_tools: ['create_recipe_draft'] as const,
      model_invocations_used: 0,
      tool_calls_used: 0,
    };
    const shisoMetric = readShisoTurnRequest({
      ...base,
      user_message: 'Make a cake with 2 cups flour and 1 cup milk.',
      context: {
        recipe: null,
        nutrition: { available: false },
        recipeKey: null,
        sessionIdentity: null,
        measurementPreference: 'metric',
      },
    });
    expect(shisoMetric).not.toBeNull();
    const shisoMetricPrompt = buildShisoPromptParts(shisoMetric!).instructions;
    expect(shisoMetricPrompt).toContain('MEASUREMENT PREFERENCE — METRIC');
    expect(shisoMetricPrompt).not.toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');

    const shisoUs = readShisoTurnRequest({
      ...base,
      user_message: 'Make a cake with 200 g flour and 250 ml milk.',
      context: {
        recipe: null,
        nutrition: { available: false },
        recipeKey: null,
        sessionIdentity: null,
        measurementPreference: 'us_customary',
      },
    });
    expect(shisoUs).not.toBeNull();
    const shisoUsPrompt = buildShisoPromptParts(shisoUs!).instructions;
    expect(shisoUsPrompt).toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(shisoUsPrompt).not.toContain('MEASUREMENT PREFERENCE — METRIC');

    const shisoExplicit = readShisoTurnRequest({
      ...base,
      user_message: 'Write this recipe in cups and Fahrenheit.',
      context: {
        recipe: null,
        nutrition: { available: false },
        recipeKey: null,
        sessionIdentity: null,
        measurementPreference: 'metric',
      },
    });
    expect(shisoExplicit).not.toBeNull();
    const shisoExplicitPrompt = buildShisoPromptParts(shisoExplicit!).instructions;
    expect(shisoExplicitPrompt).toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(shisoExplicitPrompt).not.toContain('MEASUREMENT PREFERENCE — METRIC');
  });

  it('propagates the preference through the SHISO turn prompt and respects existing working drafts', () => {
    const base = {
      turn_version: SHISO_TURN_CONTRACT_VERSION,
      user_message: 'Make a lemony pasta recipe',
      history: [],
      available_tools: ['create_recipe_draft'] as const,
      context: {
        recipe: null,
        nutrition: { available: false },
        recipeKey: null,
        sessionIdentity: null,
        measurementPreference: 'metric' as const,
      },
      model_invocations_used: 0,
      tool_calls_used: 0,
    };
    const metricBody = readShisoTurnRequest(base);
    expect(metricBody).not.toBeNull();
    const metricParts = buildShisoPromptParts(metricBody!);
    expect(metricParts.instructions).toContain('MEASUREMENT PREFERENCE — METRIC');
    expect(metricParts.prompt).toContain('milliliters and liters');

    const explicitBody = readShisoTurnRequest({
      ...base,
      user_message: 'Make a lemony pasta recipe in cups and Fahrenheit',
      context: { ...base.context, measurementPreference: 'metric' },
    });
    expect(explicitBody).not.toBeNull();
    expect(buildShisoPromptParts(explicitBody!).instructions).toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');

    const existingBody = readShisoTurnRequest({
      ...base,
      context: {
        ...base.context,
        measurementPreference: 'metric',
        draft: {
          title: 'Existing Pasta',
          servings: 4,
          ingredientCount: 1,
          ingredients: ['200 g spaghetti'],
          stepCount: 1,
          unsaved: true,
          imageRequested: false,
        },
      },
    });
    expect(existingBody).not.toBeNull();
    expect(buildShisoPromptParts(existingBody!).instructions).not.toContain('MEASUREMENT PREFERENCE');
    const explicitExisting = readShisoTurnRequest({
      ...base,
      user_message: 'Convert this recipe to metric measurements',
      context: {
        ...base.context,
        measurementPreference: 'metric',
        draft: {
          title: 'Existing Pasta',
          servings: 4,
          ingredientCount: 1,
          ingredients: ['2 cups spaghetti'],
          stepCount: 1,
          unsaved: true,
          imageRequested: false,
        },
      },
    });
    expect(explicitExisting).not.toBeNull();
    expect(buildShisoPromptParts(explicitExisting!).instructions).toContain('MEASUREMENT PREFERENCE — METRIC');

    // A conversation bound to an existing Vault recipe never receives the
    // stored preference implicitly, but an explicit conversion still applies.
    const boundRecipeBody = readShisoTurnRequest({
      ...base,
      user_message: 'What side would go well with this?',
      context: {
        ...base.context,
        recipe: { title: 'Existing Pasta', servings: 4, ingredientCount: 3, stepCount: 2 },
        measurementPreference: 'metric',
      },
    });
    expect(boundRecipeBody).not.toBeNull();
    expect(buildShisoPromptParts(boundRecipeBody!).instructions).not.toContain('MEASUREMENT PREFERENCE');
    const boundRecipeExplicit = readShisoTurnRequest({
      ...base,
      user_message: 'Convert this recipe to metric measurements.',
      context: {
        ...base.context,
        recipe: { title: 'Existing Pasta', servings: 4, ingredientCount: 3, stepCount: 2 },
        measurementPreference: 'us_customary',
      },
    });
    expect(boundRecipeExplicit).not.toBeNull();
    expect(buildShisoPromptParts(boundRecipeExplicit!).instructions).toContain('MEASUREMENT PREFERENCE — METRIC');
  });

  it('adds the effective preference to the client generation contract, including explicit overrides', async () => {
    expect(buildCreateRecipeRequest('Make pasta', { measurementPreference: 'metric' })).toMatchObject({
      measurementPreference: 'metric',
    });
    expect(buildCreateRecipeRequest('Make a cake with 2 cups flour and 1 cup milk.', { measurementPreference: 'metric' })).toMatchObject({
      measurementPreference: 'metric',
    });
    expect(buildCreateRecipeRequest('Make a cake with 200 g flour and 250 ml milk.', { measurementPreference: 'us_customary' })).toMatchObject({
      measurementPreference: 'us_customary',
    });
    expect(buildCreateRecipeRequest('Make pasta in cups and Fahrenheit', { measurementPreference: 'metric' })).toMatchObject({
      measurementPreference: 'us_customary',
    });
    expect(buildCreateRecipeRequest('Make pasta', { measurementPreference: 'none' })).not.toHaveProperty('measurementPreference');
    expect(buildCreateRecipeRequest('Make it spicier', { measurementPreference: 'metric' }, DRAFT)).not.toHaveProperty('measurementPreference');
    expect(buildCreateRecipeRequest('Convert it to metric', { measurementPreference: 'us_customary' }, DRAFT)).toMatchObject({
      measurementPreference: 'metric',
      currentDraft: DRAFT,
    });

    let sentBody: unknown;
    const network = {
      post: async <T, B>(_path: string, body: B): Promise<NetworkResponse<T>> => {
        sentBody = body;
        return {
          status: 200,
          ok: true,
          data: { draft: DRAFT, provenance: { generated: true, providerId: 'gemini', model: 'fixture-model' } } as T,
        };
      },
      get: async () => ({ status: 200, ok: true, data: undefined }),
      request: async () => ({ status: 200, ok: true, data: undefined }),
    } as unknown as NetworkAdapter;
    // Hydrate AI selections using the same settings authority before calling the client.
    const { settings } = memorySettings();
    const { hydrateAiSelections } = await import('../../src/application/aiSelection');
    await hydrateAiSelections(settings);
    await requestGeneratedRecipe(network, 'Make a lemony pasta', { measurementPreference: 'metric' });
    expect(sentBody).toMatchObject({ prompt: 'Make a lemony pasta', measurementPreference: 'metric' });
  });
});
