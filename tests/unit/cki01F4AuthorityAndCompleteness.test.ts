import { beforeAll, describe, expect, it } from 'vitest';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import {
  createShisoVaultCapability,
  type ShisoVaultCapability,
  type ShisoVaultCapabilitySource,
  type ShisoVaultInvestigationResult,
  type ShisoVaultRecipeDetail,
} from '../../src/application/shisoVaultCapabilities';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  captureShisoTaskEvidence,
  createShisoTaskEvidenceStore,
  formatShisoTaskEvidenceGap,
  pendingShisoTaskEvidenceGap,
  type ShisoTaskEvidenceStore,
} from '../../src/application/shisoTaskEvidence';
import { classifyTurnRestrictions, prohibitedTurnOperation } from '../../src/core/shiso/turnRestrictions';
import type { ShisoObservation } from '../../src/core/shiso/protocol';
import type { ShisoTurnResponse } from '../../src/core/shiso/protocol';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';

function recipe(
  id: string,
  title: string,
  ingredients: string[],
  instructions: string[],
): ObsidianRecipe {
  return {
    id,
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
    rawMarkdown: `# ${title}`,
    title,
    tags: ['food/recipes'],
    category: 'Salad',
    cuisine: 'Test',
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    prepTime: '5 mins',
    cookTime: '5 mins',
    totalTime: '10 mins',
    ingredients: ingredients.map((original) => ({
      original,
      name: original.replace(/^\d+\s+\S+\s+/, '').trim() || original,
    })),
    instructions: instructions.map((text, index) => ({ stepNumber: index + 1, text })),
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function saladVault(): ObsidianRecipe[] {
  return [
    recipe('source-salad', 'Source Salad', ['2 cups kale', '1 lemon'], ['Toss kale with lemon.']),
    recipe('target-salad', 'Target Salad', ['2 cups romaine', '1 lemon'], ['Toss romaine with lemon.']),
  ];
}

function vaultCapability(recipes: ObsidianRecipe[]): ShisoVaultCapability {
  const source: ShisoVaultCapabilitySource = {
    getRecipes: () => recipes,
    getNoteCount: () => 0,
    getIdentity: () => ({ id: 'cki01-f4-fixture-vault', source: 'personal' }),
    getLifecycleId: () => 'cki01-f4-lifecycle',
  };
  return createShisoVaultCapability(source);
}

function spiedVault(recipes: ObsidianRecipe[]) {
  const base = vaultCapability(recipes);
  const calls = {
    status: 0,
    index: 0,
    search: 0,
    getRecipe: 0,
    select: 0,
    selected: 0,
    investigate: 0,
    inventory: 0,
  };
  const capability = {
    getStatus: () => {
      calls.status += 1;
      return base.getStatus();
    },
    searchRecipes: (...args: Parameters<ShisoVaultCapability['searchRecipes']>) => {
      calls.search += 1;
      return base.searchRecipes(...args);
    },
    ...(base.indexRecipes !== undefined
      ? {
          indexRecipes: (...args: Parameters<NonNullable<ShisoVaultCapability['indexRecipes']>>) => {
            calls.index += 1;
            return base.indexRecipes!(...args);
          },
        }
      : {}),
    getRecipe: (recipeId: string) => {
      calls.getRecipe += 1;
      return base.getRecipe(recipeId);
    },
    selectRecipe: (recipeId: string) => {
      calls.select += 1;
      return base.selectRecipe(recipeId);
    },
    getSelectedRecipe: () => {
      calls.selected += 1;
      return base.getSelectedRecipe();
    },
    ...(base.investigateRecipes !== undefined
      ? {
          investigateRecipes: (...args: Parameters<NonNullable<ShisoVaultCapability['investigateRecipes']>>) => {
            calls.investigate += 1;
            return base.investigateRecipes!(...args);
          },
        }
      : {}),
    ...(base.inventoryImages !== undefined
      ? {
          inventoryImages: (...args: Parameters<NonNullable<ShisoVaultCapability['inventoryImages']>>) => {
            calls.inventory += 1;
            return base.inventoryImages!(...args);
          },
        }
      : {}),
  } as ShisoVaultCapability;
  return { capability, calls };
}

function toolContextFor(
  vault: ShisoVaultCapability | undefined,
  activeRecipe: ObsidianRecipe | null = null,
): ShisoToolContext {
  return {
    session: null,
    recipe: activeRecipe === null ? null : {
      identity: activeRecipe.id,
      title: activeRecipe.title,
      servings: activeRecipe.servings,
      ingredients: activeRecipe.ingredients,
      instructions: activeRecipe.instructions,
    },
    nutrition: null,
    vault,
  } as unknown as ShisoToolContext;
}

const CONTEXT = {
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
  sessionIdentity: 'cki01-f4-session',
};

function activeContext(active: ObsidianRecipe) {
  return {
    ...CONTEXT,
    recipe: {
      title: active.title,
      servings: active.servings,
      ingredientCount: active.ingredients.length,
      stepCount: active.instructions.length,
    },
    recipeKey: active.id,
  };
}

function toolRequest(tool: string, args: Record<string, unknown>) {
  return { ok: true as const, kind: 'tool_request' as const, tool, args: { tool, ...args } };
}

function reply(text: string) {
  return { ok: true as const, kind: 'reply' as const, text, proposals: [] };
}

function scriptedNetwork(script: Array<Record<string, unknown>>) {
  const calls: Array<Record<string, unknown>> = [];
  let index = 0;
  let priorToolRequests = 0;
  const post = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
    calls.push(JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>);
    const entry = script[index] ?? reply('No scripted response remains.');
    index += 1;
    const response = {
      ...entry,
      model_invocations_used: index,
      tool_calls_used: priorToolRequests,
    };
    if (response['kind'] === 'tool_request') priorToolRequests += 1;
    return { status: 200, ok: true, data: response as ShisoTurnResponse };
  };
  return {
    network: { post, request: post, get: post } as unknown as NetworkAdapter,
    calls,
  };
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null });
});

function investigationObservation(store: ShisoTaskEvidenceStore): void {
  captureShisoTaskEvidence(store, {
    ok: true,
    tool: 'investigate_vault_recipes',
    summary: 'Found one related recipe.',
    data: {
      mode: 'similar',
      termination: 'complete',
      coverage_complete: true,
      truncated: false,
      total_recipes: 2,
      scanned_recipes: 2,
      total_matches: 1,
      included_recipes: 1,
      omitted_matches: 0,
      source_recipe: { id: 'source-salad', title: 'Source Salad' },
      similar: [{
        id: 'target-salad',
        title: 'Target Salad',
        reason: 'shared ingredients',
        shared_ingredients: ['lemon'],
        dish_family: 'salad',
        score: 0.8,
      }],
    },
  } as unknown as ShisoObservation);
}

function captureRecipeObservation(
  store: ShisoTaskEvidenceStore,
  tool: 'get_vault_recipe' | 'get_current_recipe',
  data: Record<string, unknown>,
): void {
  captureShisoTaskEvidence(store, {
    ok: true,
    tool,
    summary: 'Recipe detail.',
    data,
  } as unknown as ShisoObservation);
}

const SIMILAR_PROMPT = 'Find three recipes similar to the active recipe.';

describe('CKI-01-F4 — no-Vault authority at orchestration and execution boundaries', () => {
  it('classifies explicit Vault prohibitions without affecting ordinary culinary comparison', () => {
    const prohibited = classifyTurnRestrictions('Compare two salad recipes without accessing my Vault; give me general criteria.');
    expect(prohibited).toMatchObject({
      prohibitVaultAccess: true,
      restricted: true,
    });
    for (const message of [
      'Do not access my Vault; compare two salad recipes and give me general criteria.',
      'Compare two salad recipes without reading the Vault.',
      "Don't search my Vault; give me general criteria.",
      'Compare two salad recipes, not my Vault; give me general criteria.',
      'No Vault access, please; compare two salad recipes.',
      'Leave my Vault alone and compare two salad recipes.',
    ]) {
      expect(classifyTurnRestrictions(message).prohibitVaultAccess, message).toBe(true);
    }

    for (const message of [
      'Compare five chicken recipes and recommend one.',
      'Compare two salad recipes without sugar and give me general criteria.',
      'How can I balance sweetness and acidity in a pineapple smoothie?',
      'Generate nutrition, apply, and save.',
    ]) {
      expect(classifyTurnRestrictions(message).prohibitVaultAccess, message).toBe(false);
    }
    expect(prohibitedTurnOperation('investigate_vault_recipes', prohibited)).toBe('vault');
    expect(prohibitedTurnOperation('get_vault_recipe', prohibited)).toBe('vault');
    expect(prohibitedTurnOperation('get_vault_status', prohibited)).toBe('vault');
    expect(prohibitedTurnOperation('get_current_recipe', prohibited)).toBeNull();
  });

  it('does not generate an evidence gap for an explicitly no-Vault comparison', () => {
    const message = 'Compare two salad recipes without accessing my Vault; give me general criteria.';
    const store = createShisoTaskEvidenceStore();
    const restrictions = classifyTurnRestrictions(message);
    expect(pendingShisoTaskEvidenceGap(message, store, {
      turnRestrictions: restrictions,
      vaultInvestigationAvailable: true,
      recipeReadAvailable: true,
      recipePaginationAvailable: true,
      activeRecipeAvailable: true,
    })).toBeNull();
    // Without the explicit restriction the same relationship objective remains
    // eligible for the existing Vault investigation gate.
    expect(pendingShisoTaskEvidenceGap('Compare two salad recipes and give me general criteria.', store, {
      vaultInvestigationAvailable: true,
      recipeReadAvailable: true,
      recipePaginationAvailable: true,
      activeRecipeAvailable: true,
      turnRestrictions: classifyTurnRestrictions('Compare two salad recipes and give me general criteria.'),
    })).toMatchObject({ kind: 'vault_investigation', mode: 'compare' });
  });

  it('runs a general culinary comparison without a Vault requirement or capability call', async () => {
    const { capability, calls: vaultCalls } = spiedVault(saladVault());
    const answer = 'Compare texture, acidity, richness, and preparation effort. A crisp salad balances richness with acidity.';
    const { network, calls } = scriptedNetwork([reply(answer)]);
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext: toolContextFor(capability) },
      initialShisoConversation(),
      'Compare two salad recipes without accessing my Vault; give me general criteria.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message).toBe(answer);
    expect(outcome.toolsUsed).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!['continuation']).toBeUndefined();
    const available = calls[0]!['available_tools'] as readonly string[];
    for (const tool of [
      'get_vault_status', 'get_vault_index', 'search_vault_recipes',
      'get_vault_recipe', 'select_vault_recipe', 'investigate_vault_recipes',
      'inventory_vault_images',
    ]) {
      expect(available, tool).not.toContain(tool);
    }
    expect(vaultCalls).toEqual({
      status: 0, index: 0, search: 0, getRecipe: 0, select: 0,
      selected: 0, investigate: 0, inventory: 0,
    });
  });

  it('blocks a model-requested Vault investigation before it reaches the Vault capability', async () => {
    const { capability, calls: vaultCalls } = spiedVault(saladVault());
    const answer = 'Fast weeknight dinners work best as: sheet-pan chicken or fish with a vegetable; one-pot pasta or soup; and grain bowls with a prepared sauce.';
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'compare', query: 'salad', limit: 2 }),
      reply(answer),
    ]);
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext: toolContextFor(capability) },
      initialShisoConversation(),
      'Suggest three fast weeknight dinners without accessing my Vault.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message).toContain('prohibits accessing the Vault in this turn');
    expect(outcome.message).not.toContain('Vault investigation:');
    expect(outcome.toolsUsed).toEqual(['investigate_vault_recipes']);
    expect(calls).toHaveLength(2);
    const available = calls[0]!['available_tools'] as readonly string[];
    expect(available).not.toContain('investigate_vault_recipes');
    expect(calls[1]!['observation']).toMatchObject({
      ok: false,
      tool: 'investigate_vault_recipes',
      code: 'operation_prohibited',
    });
    expect(vaultCalls).toEqual({
      status: 0, index: 0, search: 0, getRecipe: 0, select: 0,
      selected: 0, investigate: 0, inventory: 0,
    });
  });

  it('rejects every Vault capability tool at the executeShisoTool boundary without calling it', async () => {
    const { capability, calls } = spiedVault(saladVault());
    const restriction = classifyTurnRestrictions('Compare two salad recipes without accessing my Vault.');
    const context = {
      ...toolContextFor(capability),
      turnRestrictions: restriction,
    } as ShisoToolContext;
    const attempts: Array<[Parameters<typeof executeShisoTool>[0], string]> = [
      [{ tool: 'get_vault_status' }, 'operation_prohibited'],
      [{ tool: 'get_vault_index', offset: 0, limit: 10 }, 'operation_prohibited'],
      [{ tool: 'search_vault_recipes', query: 'salad' }, 'operation_prohibited'],
      [{ tool: 'get_vault_recipe', recipe_id: 'source-salad' }, 'operation_prohibited'],
      [{ tool: 'select_vault_recipe', recipe_id: 'source-salad' }, 'operation_prohibited'],
      [{ tool: 'investigate_vault_recipes', mode: 'compare', query: 'salad', limit: 2 }, 'operation_prohibited'],
      [{ tool: 'inventory_vault_images', status: 'all', offset: 0, limit: 10 }, 'operation_prohibited'],
      [{ tool: 'get_current_recipe' }, 'no_active_recipe'],
    ];
    for (const [args, code] of attempts) {
      const observation = await executeShisoTool(args, context);
      expect(observation.ok, args.tool).toBe(false);
      if (!observation.ok) {
        expect((observation as { code?: string }).code, args.tool).toBe(code);
        if (code === 'operation_prohibited') {
          expect((observation as { message: string }).message).toMatch(/prohibits accessing the Vault/i);
        }
      }
    }
    // get_capability_status may run, but must not inspect Vault state under the
    // explicit restriction.
    const status = await executeShisoTool({ tool: 'get_capability_status' }, context);
    expect(status.ok).toBe(true);
    if (status.ok) expect(status.data['vault_available']).toBe(false);
    expect(calls).toEqual({
      status: 0, index: 0, search: 0, getRecipe: 0, select: 0,
      selected: 0, investigate: 0, inventory: 0,
    });
  });
});

describe('CKI-01-F4 — partial recipe evidence is never classified as complete', () => {
  it('keeps a truncated ingredient and instruction record incomplete in the evidence gap', () => {
    const store = createShisoTaskEvidenceStore();
    investigationObservation(store);
    captureRecipeObservation(store, 'get_vault_recipe', {
      id: 'target-salad',
      title: 'Target Salad',
      recipe_revision: 'revision-partial',
      ingredients: [{ text: '1 cup kale', name: 'kale' }],
      ingredients_total: 8,
      ingredients_truncated: true,
      instructions: [],
      instructions_total: 4,
      instructions_truncated: true,
    });
    const gap = pendingShisoTaskEvidenceGap(SIMILAR_PROMPT, store, {
      vaultInvestigationAvailable: true,
      recipeReadAvailable: true,
      recipePaginationAvailable: true,
      activeRecipeAvailable: true,
    });
    expect(gap).not.toBeNull();
    expect(gap).toMatchObject({ kind: 'recipe_details', mode: 'similar' });
    expect(gap?.missing).toEqual([{ id: 'target-salad', title: 'Target Salad' }]);
    expect(gap?.detailIssues?.[0]).toMatchObject({
      id: 'target-salad',
      recorded: true,
      ingredientsCaptured: 1,
      ingredientsTotal: 8,
      ingredientsIncomplete: true,
      ingredientsTruncated: true,
      ingredientsRetrievable: false,
      instructionsCaptured: 0,
      instructionsTotal: 4,
      instructionsIncomplete: true,
      instructionsTruncated: true,
      instructionsRetrievable: false,
      instructionsPaginationAvailable: false,
    });
    const instruction = formatShisoTaskEvidenceGap(gap!);
    expect(instruction).toContain('incomplete');
    expect(instruction).toContain('1/8 truncated');
    expect(instruction).toContain('0/4 truncated');
    expect(instruction).toMatch(/limitation/i);
    expect(instruction).toContain('without changing the active recipe');
    expect(instruction).not.toContain('select_vault_recipe');
  });

  it('detects incomplete counts even without a source truncation flag and accepts complete totals', () => {
    const store = createShisoTaskEvidenceStore();
    investigationObservation(store);
    captureRecipeObservation(store, 'get_vault_recipe', {
      id: 'target-salad',
      title: 'Target Salad',
      recipe_revision: 'revision-count-only',
      ingredients: [{ text: '1 cup kale', name: 'kale' }],
      ingredients_total: 8,
      instructions: [{ text: 'Toss.' }],
      instructions_total: 4,
    });
    expect(pendingShisoTaskEvidenceGap(SIMILAR_PROMPT, store, {
      vaultInvestigationAvailable: true,
      recipeReadAvailable: true,
      recipePaginationAvailable: true,
      activeRecipeAvailable: true,
    })).not.toBeNull();

    const complete = createShisoTaskEvidenceStore();
    investigationObservation(complete);
    captureRecipeObservation(complete, 'get_vault_recipe', {
      id: 'target-salad',
      title: 'Target Salad',
      recipe_revision: 'revision-complete',
      ingredients: Array.from({ length: 8 }, (_, index) => ({ text: `ingredient ${index + 1}`, name: `ingredient ${index + 1}` })),
      ingredients_total: 8,
      ingredients_truncated: false,
      instructions: Array.from({ length: 4 }, (_, index) => ({ text: `Step ${index + 1}.`, step_ref: `step:${index}` })),
      instructions_total: 4,
      instructions_truncated: false,
    });
    expect(pendingShisoTaskEvidenceGap(SIMILAR_PROMPT, complete, {
      vaultInvestigationAvailable: true,
      recipeReadAvailable: true,
      recipePaginationAvailable: true,
      activeRecipeAvailable: true,
    })).toBeNull();
  });

  it('merges existing get_current_recipe instruction pagination and only clears the gap when all indexes exist', () => {
    const store = createShisoTaskEvidenceStore();
    investigationObservation(store);
    const base = {
      recipe_id: 'target-salad',
      title: 'Target Salad',
      recipe_revision: 'revision-paged',
      ingredients: [
        { text: '2 cups kale', name: 'kale' },
        { text: '1 lemon', name: 'lemon' },
      ],
      ingredients_total: 2,
      ingredients_truncated: false,
      instructions_total: 4,
    };
    captureRecipeObservation(store, 'get_current_recipe', {
      ...base,
      instructions: [
        { index: 0, text: 'First step.' },
        { index: 1, text: 'Second step.' },
      ],
      instructions_complete: false,
      instructions_offset: 0,
      next_instruction_offset: 2,
    });
    expect(pendingShisoTaskEvidenceGap(SIMILAR_PROMPT, store, {
      vaultInvestigationAvailable: true,
      recipeReadAvailable: true,
      recipePaginationAvailable: true,
      activeRecipeAvailable: true,
    })).not.toBeNull();
    captureRecipeObservation(store, 'get_current_recipe', {
      ...base,
      instructions: [
        { index: 2, text: 'Third step.' },
        { index: 3, text: 'Fourth step.' },
      ],
      instructions_complete: true,
      instructions_offset: 2,
      next_instruction_offset: null,
    });
    expect(pendingShisoTaskEvidenceGap(SIMILAR_PROMPT, store, {
      vaultInvestigationAvailable: true,
      recipeReadAvailable: true,
      recipePaginationAvailable: true,
      activeRecipeAvailable: true,
    })).toBeNull();
  });

  it('retrieves missing instruction pages through the real conversation loop before accepting synthesis', async () => {
    const longRecipe = recipe(
      'long-salad',
      'Long Method Salad',
      ['2 cups kale', '1 lemon', '1 tbsp olive oil'],
      Array.from({ length: 30 }, (_, index) => `Detailed method step ${index + 1}.`),
    );
    const vault = vaultCapability([longRecipe]);
    const finalText = 'The full 30-step method was reviewed; this is a composed salad with a lemon dressing.';
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'compare', query: 'salad', limit: 1 }),
      reply('I found the salad recipe and will read the rest of its method next.'),
      toolRequest('get_vault_recipe', { recipe_id: 'long-salad', instruction_offset: 0, instruction_limit: 20 }),
      toolRequest('get_vault_recipe', { recipe_id: 'long-salad', instruction_offset: 20, instruction_limit: 20 }),
      reply(finalText),
    ]);
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext: toolContextFor(vault) },
      initialShisoConversation(),
      'Compare one salad recipe and recommend it.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message).toBe(finalText);
    expect(outcome.toolsUsed).toEqual([
      'investigate_vault_recipes',
      'get_vault_recipe',
      'get_vault_recipe',
    ]);
    expect(calls).toHaveLength(5);
    const firstRecovery = (calls[2]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'];
    expect(String(firstRecovery ?? '')).toContain('instructions 12/30 truncated');
    expect(String(firstRecovery ?? '')).toContain('read-only paged get_vault_recipe');
    expect(String(firstRecovery ?? '')).not.toContain('select_vault_recipe');
    expect((calls[4]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap']).toBeUndefined();
    expect(outcome.state.messages).toEqual([
      { role: 'user', text: 'Compare one salad recipe and recommend it.' },
      { role: 'assistant', text: finalText, proposalCount: 0 },
    ]);
  });

  it('stays bounded and appends an honest limitation when a truncated recipe cannot be expanded', async () => {
    const active = recipe('source-salad', 'Source Salad', ['2 cups kale', '1 lemon'], ['Toss kale with lemon.']);
    const partialDetail = {
      id: 'target-salad',
      title: 'Target Salad',
      category: 'Salad',
      cuisine: 'Test',
      tags: [],
      servings: 2,
      difficulty: 'Easy',
      matched_fields: [],
      ingredient_preview: ['1 cup kale'],
      file_name: 'Target Salad.md',
      file_path: 'Recipes/Target Salad.md',
      recipe_revision: 'revision-partial',
      description: '',
      ingredients: [{ text: '1 cup kale', name: 'kale' }],
      instructions: [],
      ingredients_total: 8,
      ingredients_truncated: true,
      instructions_total: 4,
      instructions_truncated: true,
      metadata: {},
    } as unknown as ShisoVaultRecipeDetail;
    const investigationResult = {
      mode: 'similar',
      vault_scope: 'scope',
      total_recipes: 2,
      scanned_recipes: 2,
      scan_complete: true,
      total_matches: 1,
      included_recipes: 1,
      omitted_matches: 0,
      coverage_complete: true,
      truncated: false,
      termination: 'complete',
      source_recipe: { id: 'source-salad', title: 'Source Salad', dish_family: 'salad' },
      similar: [{
        id: 'target-salad',
        title: 'Target Salad',
        reason: 'shared ingredients',
        shared_ingredients: ['lemon'],
        dish_family: 'salad',
        score: 0.8,
        recipe_revision: 'revision-partial',
        file_path: 'Recipes/Target Salad.md',
      }],
    } as unknown as ShisoVaultInvestigationResult;
    const partialVault = {
      getStatus: () => ({
        vault_id: 'partial-vault', source: 'personal', recipe_count: 2, note_count: 0,
        connected: true, lifecycle_id: 'partial-lifecycle',
      }),
      searchRecipes: () => ({ query: '', field: 'all', results: [], total_matches: 0, truncated: false }),
      getRecipe: (recipeId: string) => recipeId === 'target-salad' ? partialDetail : null,
      selectRecipe: (recipeId: string) => recipeId === 'target-salad'
        ? { vault_id: 'partial-vault', recipe_id: 'target-salad', title: 'Target Salad' }
        : null,
      getSelectedRecipe: () => null,
      investigateRecipes: () => investigationResult,
    } as unknown as ShisoVaultCapability;
    const earlyPromise = 'I recommend Target Salad after reviewing its full recipe.';
    const finalReply = 'Target Salad remains the best match based on the details I could read.';
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'similar', limit: 1 }),
      toolRequest('get_vault_recipe', { recipe_id: 'target-salad' }),
      reply(earlyPromise),
      reply(finalReply),
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: activeContext(active),
        toolContext: toolContextFor(partialVault, active),
      },
      initialShisoConversation(),
      SIMILAR_PROMPT,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.toolsUsed).toEqual(['investigate_vault_recipes', 'get_vault_recipe']);
    expect(calls).toHaveLength(4);
    const recoveryGap = String((calls[3]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'] ?? '');
    expect(recoveryGap).toContain('Target Salad');
    expect(recoveryGap).toContain('ingredients 1/8 truncated');
    expect(recoveryGap).toContain('instructions 0/4 truncated');
    expect(recoveryGap).toMatch(/limitation/i);
    expect(outcome.message).toContain(finalReply);
    expect(outcome.message).toContain('Evidence limitation:');
    expect(outcome.message).toContain('1 of 8 ingredients captured (truncated)');
    expect(outcome.message).toContain('0 of 4 instructions captured (truncated/incomplete)');
    expect(outcome.message).not.toContain(earlyPromise);
    expect(outcome.message).not.toMatch(/Application evidence|get_current_recipe|investigate_vault_recipes/);
    expect(outcome.state.messages.at(-1)).toMatchObject({
      role: 'assistant',
      text: outcome.message,
    });
  });
});
