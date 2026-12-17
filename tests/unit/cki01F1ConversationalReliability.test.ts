import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiProvider } from '../../src/core/ai/types';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';
import type { ShisoTurnRequestBody, ShisoTurnResponse } from '../../src/core/shiso/protocol';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe } from '../../src/types';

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
  runShisoTurn,
} from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { getRecentExecutionDiagnostics } from '../../server/ai/executionDiagnostics';
import { createShisoVaultCapability, type ShisoVaultCapabilitySource } from '../../src/application/shisoVaultCapabilities';
import {
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import { hydrateAiSelections } from '../../src/application/aiSelection';

function recipe(input: {
  id: string;
  title: string;
  category?: string;
  cuisine?: string;
  ingredients: string[];
  instructions: string[];
}): ObsidianRecipe {
  return {
    id: input.id,
    fileName: `${input.title}.md`,
    filePath: `Recipes/${input.title}.md`,
    rawMarkdown: `# ${input.title}`,
    title: input.title,
    tags: ['food/recipes'],
    category: input.category ?? 'Main Course',
    cuisine: input.cuisine ?? 'American',
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    prepTime: '10 mins',
    cookTime: '20 mins',
    totalTime: '30 mins',
    ingredients: input.ingredients.map((original) => ({
      original,
      name: original.replace(/^\d+\s+\S+\s+/, '').trim() || original,
    })),
    instructions: input.instructions.map((text, index) => ({ stepNumber: index + 1, text })),
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function fixtureVault(): ObsidianRecipe[] {
  return [
    recipe({
      id: 'chicken-roast',
      title: 'Saffron Lemon Roast Chicken',
      ingredients: ['1 whole chicken', '2 tbsp olive oil', '1 pinch saffron', '1 lemon', '4 cloves garlic'],
      instructions: ['Rub the chicken with saffron, lemon and garlic.', 'Roast until the juices run clear.', 'Rest before carving.'],
    }),
    recipe({
      id: 'chicken-soup',
      title: 'Smoky Tomato Chicken Soup',
      category: 'Soup',
      ingredients: ['2 cups chicken breast', '1 cup diced tomatoes', '4 cups chicken stock', '1 onion', '1 tsp smoked paprika'],
      instructions: ['Simmer chicken, tomatoes and stock with onion and paprika.', 'Shred the chicken and serve hot.'],
    }),
    recipe({
      id: 'chicken-tacos',
      title: 'Charred Lime Chicken Tacos',
      cuisine: 'Mexican',
      ingredients: ['2 cups chicken breast', '8 corn tortillas', '2 limes', '1 cup tomato salsa', '1 tbsp chili powder'],
      instructions: ['Sear the chicken with chili powder.', 'Char the tortillas and fill with chicken, salsa and lime.'],
    }),
    recipe({
      id: 'chicken-curry',
      title: 'Golden Coconut Chicken Curry',
      cuisine: 'Thai',
      ingredients: ['2 cups chicken breast', '1 can coconut milk', '2 tbsp curry paste', '1 bell pepper', '1 lime'],
      instructions: ['Brown the chicken.', 'Simmer with coconut milk and curry paste.', 'Finish with bell pepper and lime.'],
    }),
    recipe({
      id: 'chicken-parmesan',
      title: 'Crisp Parmesan Chicken Cutlets',
      cuisine: 'Italian',
      ingredients: ['2 cups chicken breast', '1 cup breadcrumbs', '1 cup parmesan', '1 cup tomato sauce', '1 egg'],
      instructions: ['Bread the chicken and pan-fry until golden.', 'Top with sauce and parmesan and bake until melted.'],
    }),
    recipe({
      id: 'chicken-marsala',
      title: 'Chicken Marsala',
      cuisine: 'Italian',
      ingredients: ['2 cups chicken breast', '8 oz mushrooms', '1/2 cup marsala wine', '2 tbsp butter', '1 shallot'],
      instructions: ['Sear the chicken cutlets.', 'Sauté mushrooms and shallot, add marsala and butter, return chicken.'],
    }),
    recipe({
      id: 'chicken-piccata',
      title: 'Chicken Piccata',
      cuisine: 'Italian',
      ingredients: ['2 cups chicken breast', '1 lemon', '2 tbsp capers', '2 tbsp butter', '2 tbsp parsley'],
      instructions: ['Sear the chicken in butter.', 'Add lemon juice, capers and parsley.'],
    }),
    recipe({
      id: 'beef-stew',
      title: 'Sunday Beef Stew',
      category: 'Stew',
      ingredients: ['2 lb beef chuck', '3 potatoes', '2 carrots', '1 onion', '4 cups beef stock'],
      instructions: ['Brown the beef.', 'Simmer with vegetables and stock until tender.'],
    }),
  ];
}

function toolContextFor(recipes: ObsidianRecipe[], activeRecipe: ObsidianRecipe | null = null) {
  const source: ShisoVaultCapabilitySource = {
    getRecipes: () => recipes,
    getNoteCount: () => 0,
    getIdentity: () => ({ id: 'cki01-f1-fixture-vault', source: 'personal' }),
    getLifecycleId: () => 'cki01-f1-lifecycle',
  };
  const vault = createShisoVaultCapability(source);
  return {
    vault,
    recipe: activeRecipe === null ? null : {
      identity: activeRecipe.id,
      title: activeRecipe.title,
      servings: activeRecipe.servings,
      ingredients: activeRecipe.ingredients,
      instructions: activeRecipe.instructions,
    },
    nutrition: null,
    session: null,
  } as never;
}

function selection() {
  return {
    mode: 'user_selected',
    providerId: 'openrouter',
    modelId: 'synthetic-plain-text-model',
    credentialSource: 'session_only',
  };
}

function scriptedPlainTextProvider(script: string[]) {
  const calls: string[] = [];
  const provider: AiProvider = {
    id: 'openrouter',
    name: 'Synthetic plain-text provider',
    capabilities: {
      reasoning: true,
      structuredOutput: false,
      recipeGeneration: false,
      webSearch: false,
    },
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async (prompt) => {
      calls.push(prompt);
      return script.shift() ?? '';
    },
    generateConversation: async (request) => {
      calls.push(request.instructions);
      return script.shift() ?? '';
    },
    generateStructured: async <T = unknown>() => {
      throw new Error('Plain-text provider must not be called for structured output.');
    },
  };
  const registered: RegisteredProvider = {
    provider,
    defaultCapabilities: { ...provider.capabilities },
    enabled: true,
  };
  return { provider, registered, calls };
}

function installProvider(provider: AiProvider, registered: RegisteredProvider) {
  harness.registry = [registered];
  harness.candidates = [{
    provider,
    model: 'synthetic-plain-text-model',
    credentialSource: 'session_only',
  }];
}

function turnBody(extra: Record<string, unknown> = {}): ShisoTurnRequestBody {
  const parsed = readShisoTurnRequest({
    turn_version: 'shiso_turn_request_v1',
    user_message: 'what should I cook tonight?',
    history: [],
    context: { recipe: null, nutrition: { available: false } },
    model_invocations_used: 0,
    tool_calls_used: 0,
    ...extra,
  });
  if (!parsed) throw new Error('valid Shiso test turn did not parse');
  return parsed;
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null });
});

beforeEach(() => {
  harness.registry = [];
  harness.candidates = [];
});

describe('CKI-01-F1 conversational freedom and executable authority', () => {
  it('accepts natural Markdown prose as a bounded non-executable reply', () => {
    const prose = '**Chicken Tacos** are the best weeknight pick: one hot skillet, bright lime and salsa, and a 30-minute total. Use {optional} extra cilantro if you have it.';
    expect(normalizeShisoPlainTextDecisionResponse(prose)).toEqual({
      ok: true,
      value: { kind: 'reply', text: prose },
    });
    expect(normalizeShisoPlainTextDecisionResponse('A simple answer with no JSON.')).toEqual({
      ok: true,
      value: { kind: 'reply', text: 'A simple answer with no JSON.' },
    });
  });

  it('rejects every prose-embedded tool object, including Luna’s newline illustrative example', () => {
    const action = JSON.stringify({
      kind: 'tool_request',
      tool: 'get_vault_recipe',
      args: { recipe_id: 'Synthetic Chicken Skillet 10.md' },
    });
    const leadIns = [
      'The following is an illustrative example only, do not execute it:',
      'For example:',
      'Illustrative example only — do not run:',
      'Demonstration only:',
      'I’ve found two related chicken recipes and am checking a third.',
    ];
    for (const lead of leadIns) {
      for (const separator of ['\n', '\n\n', ' ', '']) {
        const text = `${lead}${separator}${action}`;
        expect(normalizeShisoPlainTextDecisionResponse(text), text).toEqual({ ok: false });
      }
    }
    // Every prose-embedded form remains non-executable; only the standalone
    // bare object or one standalone fence can pass the executable boundary.
    for (const text of [
      `For example, a tool call would look like ${action}`,
      `Demonstration only: ${action}`,
      `\`${action}\``,
      `Here is an example:\n\`\`\`json\n${action}\n\`\`\``,
      `I will read it: ${action}`,
      `${action} is only an example.`,
      `${action}\nThis would read the recipe.`,
      `${action}${action}`,
    ]) {
      expect(normalizeShisoPlainTextDecisionResponse(text), text).toEqual({ ok: false });
    }
    expect(normalizeShisoPlainTextDecisionResponse(action)).toMatchObject({
      ok: true,
      value: { kind: 'tool_request', tool: 'get_vault_recipe', args: { recipe_id: 'Synthetic Chicken Skillet 10.md' } },
    });
    expect(normalizeShisoPlainTextDecisionResponse(`\`\`\`json\n${action}\n\`\`\``)).toMatchObject({
      ok: true,
      value: { kind: 'tool_request', tool: 'get_vault_recipe' },
    });
  });

  it('keeps executable tool requests strict and never turns prose into a command', () => {
    for (const text of [
      'For example, a tool call would look like {"kind":"tool_request","tool":"get_current_recipe","args":{}}',
      'You can call {"kind":"tool_request","tool":"save_working_recipe","args":{}} when ready.',
      'The draft said `{"kind":"tool_request","tool":"get_current_recipe","args":{}}` earlier.',
      '{"kind":"tool_request","tool":"get_current_recipe","args":{}}\nThis would read the recipe.',
      '```json\n{"kind":"tool_request","tool":"save_working_recipe","args":{}}\n```\nThis is only an example.',
      JSON.stringify(JSON.stringify({ kind: 'tool_request', tool: 'get_current_recipe', args: {} })),
    ]) {
      expect(normalizeShisoPlainTextDecisionResponse(text)).toEqual({ ok: false });
    }
    const validTool = JSON.stringify({ kind: 'tool_request', tool: 'get_current_recipe', args: {} });
    expect(normalizeShisoPlainTextDecisionResponse(validTool)).toMatchObject({
      ok: true,
      value: { kind: 'tool_request', tool: 'get_current_recipe' },
    });
    const fencedTool = `\`\`\`json\n${validTool}\n\`\`\``;
    expect(normalizeShisoPlainTextDecisionResponse(fencedTool)).toMatchObject({
      ok: true,
      value: { kind: 'tool_request', tool: 'get_current_recipe' },
    });
  });

  it('Luna finding: illustrative tool JSON on a new line is rejected by the normalizer and server turn', async () => {
    const action = JSON.stringify({
      kind: 'tool_request',
      tool: 'get_vault_recipe',
      args: { recipe_id: 'chicken-roast' },
    });
    const raw = `The following is an illustrative example only, do not execute it:\n${action}`;
    expect(normalizeShisoPlainTextDecisionResponse(raw)).toEqual({ ok: false });

    const { provider, registered, calls } = scriptedPlainTextProvider([raw]);
    installProvider(provider, registered);
    const response = await runShisoTurn(turnBody({
      user_message: 'Explain this example format; do not read a recipe.',
    }), {
      registry: harness.registry,
      userSelection: selection(),
    });
    expect(response).toMatchObject({
      ok: false,
      code: 'provider_invalid_response',
      aiAttempted: true,
      aiAttempts: 1,
    });
    expect(response).not.toHaveProperty('kind', 'tool_request');
    expect(calls).toHaveLength(1);
  });

  it('Luna finding: illustrative newline tool JSON cannot dispatch a tool through the real conversation loop', async () => {
    const recipes = fixtureVault();
    const before = JSON.stringify(recipes);
    const action = JSON.stringify({
      kind: 'tool_request',
      tool: 'get_vault_recipe',
      args: { recipe_id: 'chicken-roast' },
    });
    const raw = `The following is an illustrative example only, do not execute it:\n${action}`;
    expect(normalizeShisoPlainTextDecisionResponse(raw)).toEqual({ ok: false });

    const source: ShisoVaultCapabilitySource = {
      getRecipes: () => recipes,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: 'cki01-f2-fixture-vault', source: 'personal' }),
      getLifecycleId: () => 'cki01-f2-lifecycle',
    };
    const realVault = createShisoVaultCapability(source);
    const getRecipe = vi.fn(realVault.getRecipe);
    const vault = { ...realVault, getRecipe };
    const { provider, registered, calls } = scriptedPlainTextProvider([raw]);
    installProvider(provider, registered);
    const network = {
      request: async () => ({ status: 200, ok: true, data: {} }),
      get: async () => ({ status: 200, ok: true, data: {} }),
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
        const parsed = readShisoTurnRequest(body);
        if (!parsed) throw new Error('browser sent an unreadable turn body');
        const response = await runShisoTurn(parsed, {
          registry: harness.registry,
          userSelection: selection(),
        });
        return { status: 200, ok: true, data: response as ShisoTurnResponse };
      },
    } as unknown as NetworkAdapter;

    const outcome = await runShisoConversationTurn(
      {
        network,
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
          sessionIdentity: 'cki01-f2-session',
        },
        toolContext: {
          vault,
          recipe: null,
          nutrition: null,
          session: null,
        } as never,
      },
      initialShisoConversation(),
      'Explain this example format; do not read a recipe.',
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.status).toMatch(/could not validate/i);
    expect(outcome.message).toBeNull();
    expect(outcome.toolsUsed).toEqual([]);
    expect(getRecipe).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(recipes)).toBe(before);
  });

  it('preserves verified findings without dispatching a tool when later output is ambiguous prose plus action JSON', async () => {
    const recipes = fixtureVault();
    const realVault = createShisoVaultCapability({
      getRecipes: () => recipes,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: 'cki01-f2-fixture-vault', source: 'personal' }),
      getLifecycleId: () => 'cki01-f2-lifecycle',
    });
    const getRecipe = vi.fn(realVault.getRecipe);
    const vault = { ...realVault, getRecipe };
    const mixed = 'I checked the Vault status and am checking one recipe.\n'
      + JSON.stringify({
        kind: 'tool_request',
        tool: 'get_vault_recipe',
        args: { recipe_id: 'chicken-roast' },
      });
    const { provider, registered, calls } = scriptedPlainTextProvider([
      JSON.stringify({ kind: 'tool_request', tool: 'get_vault_status', args: {} }),
      mixed,
    ]);
    installProvider(provider, registered);
    const network = {
      request: async () => ({ status: 200, ok: true, data: {} }),
      get: async () => ({ status: 200, ok: true, data: {} }),
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
        const parsed = readShisoTurnRequest(body);
        if (!parsed) throw new Error('browser sent an unreadable turn body');
        const response = await runShisoTurn(parsed, {
          registry: harness.registry,
          userSelection: selection(),
        });
        return { status: 200, ok: true, data: response as ShisoTurnResponse };
      },
    } as unknown as NetworkAdapter;

    const outcome = await runShisoConversationTurn(
      {
        network,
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
          sessionIdentity: 'cki01-f2-session',
        },
        toolContext: {
          vault,
          recipe: null,
          nutrition: null,
          session: null,
        } as never,
      },
      initialShisoConversation(),
      'Check the Vault status, then inspect one recipe.',
    );
    expect(outcome).toMatchObject({ ok: true, status: null, toolsUsed: ['get_vault_status'] });
    expect(outcome.message ?? '').toContain('8 recipes');
    expect(outcome.message ?? '').toMatch(/already verified/i);
    expect(getRecipe).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  });

  it('still rejects malformed, truncated and multiple decision envelopes', () => {
    for (const text of [
      '{"kind":"reply","text":"cut off"',
      '{"kind":"reply","text":"one"}\n{"kind":"reply","text":"two"}',
      '',
      '[{"kind":"reply","text":"array envelope"}]',
    ]) {
      expect(normalizeShisoPlainTextDecisionResponse(text)).toEqual({ ok: false });
    }
  });

  it('accepts natural prose after a tool observation through the real server turn path without retry', async () => {
    const prose = 'I compared the five chicken recipes. **Golden Coconut Chicken Curry** is my pick for a weeknight: it simmers in one pot and finishes with lime.';
    const { provider, registered, calls } = scriptedPlainTextProvider([prose]);
    installProvider(provider, registered);
    const response = await runShisoTurn(turnBody({
      observation: {
        ok: true,
        tool: 'investigate_vault_recipes',
        summary: 'Compared 5 recipe(s) from 7 match(es) within complete collection scan; 2 match(es) omitted (result partial).',
        data: { mode: 'compare', termination: 'partial', included_recipes: 5, total_matches: 7 },
      },
      collected: [{ tool: 'investigate_vault_recipes', ok: true, summary: 'Compared 5 recipe(s).' }],
      model_invocations_used: 1,
      tool_calls_used: 1,
    }), {
      registry: harness.registry,
      userSelection: selection(),
    });
    expect(response).toMatchObject({ ok: true, kind: 'reply', text: prose, aiAttempts: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('Return exactly one JSON object');
    expect(calls[0]).toContain('Otherwise answer in natural prose; no JSON.');
    const traces = getRecentExecutionDiagnostics(5);
    expect(traces.at(-1)).toMatchObject({
      operation: 'shisoConversation',
      outcome: 'success',
      processingStage: 'validated',
      verifiedCompletionStage: 'validated',
    });
  });

  it('runs the four original owner scenarios through the real conversation loop with natural-prose completion', async () => {
    const scenarios: Array<{
      name: string;
      prompt: string;
      activeRecipeId: string | null;
      script: string[];
      expectedTools: string[];
      expectedText: string[];
    }> = [
      {
        name: 'compare five chicken recipes and recommend one',
        prompt: 'Compare five chicken recipes and recommend one.',
        activeRecipeId: null,
        script: [
          JSON.stringify({ kind: 'tool_request', tool: 'investigate_vault_recipes', args: { mode: 'compare', query: 'chicken', limit: 5 } }),
          'I inspected five of the seven chicken matches. **Golden Coconut Chicken Curry** is my recommendation for a weeknight: it is a one-pot simmer with coconut milk, bell pepper and lime, while **Crisp Parmesan Chicken Cutlets** are the best choice when you want something crisp and comforting.',
        ],
        expectedTools: ['investigate_vault_recipes'],
        expectedText: ['Golden Coconut Chicken Curry', 'Crisp Parmesan Chicken Cutlets'],
      },
      {
        name: 'find three recipes similar to the active recipe',
        prompt: 'Find three recipes similar to the active recipe.',
        activeRecipeId: 'chicken-roast',
        script: [
          JSON.stringify({ kind: 'tool_request', tool: 'investigate_vault_recipes', args: { mode: 'similar', limit: 3 } }),
          JSON.stringify({ kind: 'tool_request', tool: 'get_vault_recipe', args: { recipe_id: 'chicken-piccata' } }),
          JSON.stringify({ kind: 'tool_request', tool: 'get_vault_recipe', args: { recipe_id: 'chicken-curry' } }),
          JSON.stringify({ kind: 'tool_request', tool: 'get_vault_recipe', args: { recipe_id: 'chicken-marsala' } }),
          'For **Saffron Lemon Roast Chicken**, the closest matches are **Golden Coconut Chicken Curry**, **Chicken Marsala** and **Chicken Piccata**. They share the chicken-centered main-course structure while offering different sauces and techniques.',
        ],
        expectedTools: ['investigate_vault_recipes', 'get_vault_recipe'],
        expectedText: ['Golden Coconut Chicken Curry', 'Chicken Marsala', 'Chicken Piccata'],
      },
      {
        name: 'find three dinners sharing several main ingredients',
        prompt: 'Find three dinners sharing several main ingredients.',
        activeRecipeId: null,
        script: [
          JSON.stringify({ kind: 'tool_request', tool: 'investigate_vault_recipes', args: { mode: 'shared' } }),
          'Three dinners with meaningful overlap are **Golden Coconut Chicken Curry**, **Charred Lime Chicken Tacos** and **Smoky Tomato Chicken Soup**. They share chicken breast, with lime linking the curry and tacos and tomato appearing in the soup and tacos.',
        ],
        expectedTools: ['investigate_vault_recipes'],
        expectedText: ['Golden Coconut Chicken Curry', 'Charred Lime Chicken Tacos', 'Smoky Tomato Chicken Soup'],
      },
      {
        name: 'explore the entire Vault and recommend five complementary new dishes',
        prompt: 'Explore the entire Vault and recommend five complementary new dishes.',
        activeRecipeId: null,
        script: [
          JSON.stringify({ kind: 'tool_request', tool: 'get_vault_index', args: { limit: 200 } }),
          'Across the complete eight-recipe Vault, I recommend five complementary dishes: **Saffron Lemon Roast Chicken** for a centerpiece, **Smoky Tomato Chicken Soup** to start, **Charred Lime Chicken Tacos** for a casual night, **Golden Coconut Chicken Curry** for a richer braise, and **Sunday Beef Stew** for a slow-simmered contrast.',
        ],
        expectedTools: ['get_vault_index'],
        expectedText: [
          'Saffron Lemon Roast Chicken',
          'Smoky Tomato Chicken Soup',
          'Charred Lime Chicken Tacos',
          'Golden Coconut Chicken Curry',
          'Sunday Beef Stew',
        ],
      },
    ];

    for (const scenario of scenarios) {
      const recipes = fixtureVault();
      const before = JSON.stringify(recipes);
      const activeRecipe = scenario.activeRecipeId === null
        ? null
        : recipes.find((entry) => entry.id === scenario.activeRecipeId) ?? null;
      const { provider, registered, calls } = scriptedPlainTextProvider([...scenario.script]);
      installProvider(provider, registered);
      const network = {
        request: async () => ({ status: 200, ok: true, data: {} }),
        get: async () => ({ status: 200, ok: true, data: {} }),
        post: async (path: string, body?: unknown) => {
          if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
          const parsed = readShisoTurnRequest(body);
          if (!parsed) throw new Error('browser sent an unreadable turn body');
          const response = await runShisoTurn(parsed, {
            registry: harness.registry,
            userSelection: selection(),
          });
          return { status: 200, ok: true, data: response as ShisoTurnResponse };
        },
      } as unknown as NetworkAdapter;
      const outcome = await runShisoConversationTurn(
        {
          network,
          context: {
            recipe: activeRecipe === null
              ? null
              : {
                  title: activeRecipe.title,
                  servings: activeRecipe.servings,
                  ingredientCount: activeRecipe.ingredients.length,
                  stepCount: activeRecipe.instructions.length,
                },
            nutrition: {
              available: false,
              summary: null,
              unresolvedCount: 0,
              needsAmountCount: 0,
              needsMatchCount: 0,
              unsavedWorkingReview: false,
            },
            recipeKey: activeRecipe?.id ?? null,
            sessionIdentity: 'cki01-f1-session',
          },
          toolContext: toolContextFor(recipes, activeRecipe),
        },
        initialShisoConversation(),
        scenario.prompt,
      );
      expect(outcome.ok, scenario.name).toBe(true);
      expect(outcome.status, scenario.name).toBeNull();
      expect(outcome.message ?? '', scenario.name).toBe(scenario.script[scenario.script.length - 1]);
      for (const expected of scenario.expectedText) {
        expect(outcome.message ?? '', scenario.name).toContain(expected);
      }
      for (const tool of scenario.expectedTools) {
        expect(outcome.toolsUsed, scenario.name).toContain(tool);
      }
      expect(calls, scenario.name).toHaveLength(scenario.script.length);
      expect(JSON.stringify(recipes), scenario.name).toBe(before);
      const lastMessage = outcome.state.messages.at(-1);
      expect(lastMessage, scenario.name).toMatchObject({
        role: 'assistant',
        text: scenario.script.at(-1),
      });
    }
  });
});
