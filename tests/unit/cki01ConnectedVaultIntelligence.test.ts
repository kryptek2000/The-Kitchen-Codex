import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createShisoVaultCapability,
  type ShisoVaultCapabilitySource,
} from '../../src/application/shisoVaultCapabilities';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  captureShisoTaskEvidence,
  createShisoTaskEvidenceStore,
  renderShisoTaskEvidence,
  renderShisoUserTaskEvidence,
  serializeShisoTaskEvidence,
} from '../../src/application/shisoTaskEvidence';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { parseShisoDecision, SHISO_SYSTEM_PROMPT } from '../../server/shiso/conversationTurn';
import {
  SHISO_DECISION_SCHEMA,
  SHISO_LIMITS,
  SHISO_TOOL_NAMES,
  type ShisoObservation,
  type ShisoObservationOk,
  type ShisoToolName,
} from '../../src/core/shiso/protocol';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe } from '../../src/types';

interface FixtureInput {
  id: string;
  title: string;
  category?: string;
  cuisine?: string;
  tags?: string[];
  servings?: number;
  ingredients: string[];
  instructions: string[];
}

function recipe(input: FixtureInput): ObsidianRecipe {
  return {
    id: input.id,
    fileName: `${input.title}.md`,
    filePath: `Recipes/${input.title}.md`,
    rawMarkdown: `# ${input.title}`,
    title: input.title,
    tags: input.tags ?? ['food/recipes'],
    category: input.category ?? 'Main Course',
    cuisine: input.cuisine ?? 'American',
    difficulty: 'Easy',
    rating: 0,
    servings: input.servings ?? 4,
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

function sourceFor(
  recipes: ObsidianRecipe[],
  overrides: Partial<ShisoVaultCapabilitySource> = {},
): ShisoVaultCapabilitySource {
  return {
    getRecipes: () => recipes,
    getNoteCount: () => 0,
    getIdentity: () => ({ id: 'cki-disposable-vault', source: 'personal' }),
    getLifecycleId: () => 'cki-lifecycle-1',
    ...overrides,
  };
}

function toolContextFor(
  capability: ReturnType<typeof createShisoVaultCapability>,
  overrides: Partial<ShisoToolContext> = {},
): ShisoToolContext {
  return {
    vault: capability,
    recipe: null,
    nutrition: null,
    session: null,
    ...overrides,
  } as ShisoToolContext;
}

function chickenVault(): ObsidianRecipe[] {
  return [
    recipe({
      id: 'chicken-roast',
      title: 'Lemon Herb Roast Chicken',
      cuisine: 'American',
      ingredients: ['1 whole chicken', '2 tbsp olive oil', '1 lemon', '2 sprigs rosemary', '4 cloves garlic'],
      instructions: ['Rub the chicken with oil, lemon and herbs.', 'Roast at 425°F until the juices run clear.', 'Rest before carving.'],
    }),
    recipe({
      id: 'chicken-soup',
      title: 'Chicken Noodle Soup',
      category: 'Soup',
      ingredients: ['2 cups chicken breast', '6 cups chicken stock', '2 carrots', '2 celery stalks', '1 cup egg noodles'],
      instructions: ['Simmer the chicken and aromatics in stock.', 'Shred the chicken and return it to the pot.', 'Cook the noodles gently before serving.'],
    }),
    recipe({
      id: 'chicken-tacos',
      title: 'Chicken Tacos',
      category: 'Main Course',
      cuisine: 'Mexican',
      ingredients: ['2 cups chicken breast', '2 tbsp chili powder', '12 corn tortillas', '1 cup tomato salsa', '1 lime'],
      instructions: ['Toss the chicken with chili powder and sear in a hot skillet.', 'Warm the tortillas.', 'Fill with chicken, salsa and lime.'],
    }),
    recipe({
      id: 'chicken-curry',
      title: 'Coconut Chicken Curry',
      category: 'Main Course',
      cuisine: 'Thai',
      ingredients: ['2 cups chicken breast', '1 can coconut milk', '2 tbsp curry paste', '1 cup bell pepper', '1 lime'],
      instructions: ['Brown the chicken in a Dutch oven.', 'Simmer with curry paste and coconut milk.', 'Finish with bell pepper and lime.'],
    }),
    recipe({
      id: 'chicken-parmesan',
      title: 'Chicken Parmesan',
      category: 'Main Course',
      cuisine: 'Italian',
      ingredients: ['2 cups chicken breast', '1 cup tomato sauce', '1 cup mozzarella', '1 cup breadcrumbs', '1 egg'],
      instructions: ['Bread the chicken cutlets and pan-fry until golden.', 'Top with tomato sauce and mozzarella.', 'Bake until the cheese melts and the chicken is cooked through.'],
    }),
    recipe({
      id: 'beef-stew',
      title: 'Beef Stew',
      category: 'Stew',
      ingredients: ['2 lb beef chuck', '3 potatoes', '2 carrots', '1 onion', '4 cups beef stock'],
      instructions: ['Brown the beef.', 'Simmer with vegetables and stock until tender.'],
    }),
  ];
}

function parseLedger(json: string): Record<string, unknown> {
  return JSON.parse(json) as Record<string, unknown>;
}

beforeAll(async () => { await hydrateAiSelections({ get: async () => null }); });

describe('CKI-01 — bounded read-only composite Vault investigation', () => {
  it('compares five chicken recipes with canonical identity, provenance, revisions, authored evidence and relationships', () => {
    const recipes = chickenVault();
    const before = JSON.stringify(recipes);
    const onSelectRecipe = vi.fn();
    const capability = createShisoVaultCapability(sourceFor(recipes, { onSelectRecipe }));
    const result = capability.investigateRecipes!({ mode: 'compare', query: 'chicken', limit: 5 });
    expect(result.termination).toBe('complete');
    expect(result.coverage_complete).toBe(true);
    expect(result.total_matches).toBe(5);
    expect(result.included_recipes).toBe(5);
    expect(result.recipes).toHaveLength(5);
    expect(new Set(result.recipes!.map((entry) => entry.id))).toEqual(new Set([
      'chicken-roast', 'chicken-soup', 'chicken-tacos', 'chicken-curry', 'chicken-parmesan',
    ]));
    for (const entry of result.recipes!) {
      expect(entry.recipe_revision).toMatch(/^[0-9a-f]{16}$/);
      expect(entry.file_path).toContain(entry.title);
      expect(entry.ingredients.length).toBeGreaterThan(0);
      expect(entry.instructions.length).toBeGreaterThan(0);
      expect(entry.ingredients[0]!.text.length).toBeGreaterThan(0);
    }
    const curry = result.recipes!.find((entry) => entry.id === 'chicken-curry')!;
    expect(curry.ingredients.map((entry) => entry.text)).toContain('1 can coconut milk');
    expect(curry.instructions.map((entry) => entry.text)).toContain('Simmer with curry paste and coconut milk.');
    expect(result.shared_ingredients?.some((group) => group.ingredient === 'chicken breast')).toBe(true);
    expect(result.pairs?.length).toBeGreaterThan(0);
    expect(result.shared_ingredients?.some((group) => group.ingredient === 'salt')).toBe(false);
    expect(onSelectRecipe).not.toHaveBeenCalled();
    expect(JSON.stringify(recipes)).toBe(before);
  });

  it('returns truthful exhausted-matches outcomes without fabricating recipes', () => {
    const capability = createShisoVaultCapability(sourceFor(chickenVault()));
    const result = capability.investigateRecipes!({ mode: 'compare', query: 'zzz-not-present', limit: 5 });
    expect(result.termination).toBe('exhausted_matches');
    expect(result.total_matches).toBe(0);
    expect(result.included_recipes).toBe(0);
    expect(result.recipes).toEqual([]);
    expect(result.coverage_complete).toBe(true);
  });

  it('keeps duplicate titles distinct by canonical id and reports missing requested recipes truthfully', () => {
    const recipes = [
      recipe({ id: 'dup-a', title: 'Weeknight Chicken', ingredients: ['2 cups chicken breast', '1 cup tomato'], instructions: ['Sear the chicken.'] }),
      recipe({ id: 'dup-b', title: 'Weeknight Chicken', ingredients: ['2 cups chicken breast', '1 cup rice'], instructions: ['Simmer the chicken with rice.'] }),
    ];
    const capability = createShisoVaultCapability(sourceFor(recipes));
    const partial = capability.investigateRecipes!({ mode: 'compare', recipe_ids: ['dup-a', 'dup-b', 'missing-id'] });
    expect(partial.termination).toBe('partial');
    expect(partial.missing_recipe_ids).toEqual(['missing-id']);
    expect(partial.recipes?.map((entry) => entry.id)).toEqual(['dup-a', 'dup-b']);
    expect(partial.recipes?.every((entry) => entry.title === 'Weeknight Chicken')).toBe(true);
    expect(partial.coverage_complete).toBe(false);
    expect(partial.truncated).toBe(true);

    const allMissing = capability.investigateRecipes!({ mode: 'compare', recipe_ids: ['missing-a', 'missing-b'] });
    expect(allMissing.termination).toBe('exhausted_matches');
    expect(allMissing.recipes).toEqual([]);
    expect(allMissing.missing_recipe_ids).toEqual(['missing-a', 'missing-b']);
  });

  it('reports omitted matches and partial coverage rather than claiming a subset is complete', () => {
    const many = Array.from({ length: 8 }, (_, index) => recipe({
      id: `chicken-${index}`,
      title: `Chicken Recipe ${index}`,
      ingredients: ['2 cups chicken breast', '1 cup tomato'],
      instructions: [`Cook chicken recipe ${index}.`],
    }));
    const capability = createShisoVaultCapability(sourceFor(many));
    const result = capability.investigateRecipes!({ mode: 'compare', query: 'chicken', limit: 5 });
    expect(result.termination).toBe('partial');
    expect(result.total_matches).toBe(8);
    expect(result.included_recipes).toBe(5);
    expect(result.omitted_matches).toBe(3);
    expect(result.truncated).toBe(true);
    expect(result.coverage_complete).toBe(false);
  });

  it('exposes the existing similarity authority, reasons and shared ingredients for a selected dish', () => {
    const recipes = [
      recipe({ id: 'caesar', title: 'Chicken Caesar Salad', ingredients: ['2 cups romaine', '1 cup chicken breast', '1/2 cup parmesan', '1 cup croutons'], instructions: ['Toss the romaine with chicken, parmesan and croutons.'] }),
      recipe({ id: 'greek', title: 'Greek Salad', ingredients: ['2 cups romaine', '1 cup feta', '1 cucumber', '1 cup tomato'], instructions: ['Toss the vegetables with feta.'] }),
      recipe({ id: 'cobb', title: 'Cobb Salad', ingredients: ['2 cups romaine', '1 cup chicken breast', '2 eggs', '1 cup tomato'], instructions: ['Arrange the romaine, chicken, egg and tomato.'] }),
      recipe({ id: 'alfredo', title: 'Chicken Alfredo', category: 'Main Course', ingredients: ['2 cups chicken breast', '1 cup parmesan', '1 cup heavy cream', '12 oz fettuccine'], instructions: ['Toss pasta with chicken and cream sauce.'] }),
      recipe({ id: 'soup', title: 'Chicken Soup', category: 'Soup', ingredients: ['2 cups chicken breast', '4 cups stock', '2 carrots'], instructions: ['Simmer until tender.'] }),
    ];
    const capability = createShisoVaultCapability(sourceFor(recipes));
    const result = capability.investigateRecipes!({ mode: 'similar', source_recipe_id: 'caesar' });
    expect(result.source_recipe?.id).toBe('caesar');
    expect(result.source_recipe?.recipe_revision).toMatch(/^[0-9a-f]{16}$/);
    expect(result.similar?.map((entry) => entry.id)).toContain('greek');
    expect(result.similar?.map((entry) => entry.id)).not.toContain('alfredo');
    expect(result.similar?.map((entry) => entry.id)).not.toContain('soup');
    const greek = result.similar!.find((entry) => entry.id === 'greek')!;
    expect(greek.reason).toContain('Same type · Salad');
    expect(greek.shared_ingredients).toContain('romaine');
    expect(greek.recipe_revision).toMatch(/^[0-9a-f]{16}$/);
    expect(result.termination).toBe('complete');

    const truncated = capability.investigateRecipes!({ mode: 'similar', source_recipe_id: 'caesar', limit: 1 });
    expect(truncated.termination).toBe('partial');
    expect(truncated.truncated).toBe(true);
    expect(truncated.coverage_complete).toBe(false);
  });

  it('uses the active recipe as the source when similar mode omits source_recipe_id and keeps selection unchanged', () => {
    const capability = createShisoVaultCapability(sourceFor(chickenVault()));
    const context = toolContextFor(capability, {
      recipe: {
        identity: 'chicken-soup',
        title: 'Chicken Noodle Soup',
        servings: 4,
        ingredients: [],
        instructions: [],
      },
    });
    const observation = executeShisoTool(
      { tool: 'investigate_vault_recipes', mode: 'similar' },
      context,
    ) as ShisoObservation;
    expect(observation.ok).toBe(true);
    if (!observation.ok) throw new Error('expected similar investigation');
    expect((observation.data['source_recipe'] as Record<string, unknown>)['id']).toBe('chicken-soup');
    expect(capability.getSelectedRecipe()).toBeNull();
  });

  it('finds meaningful shared ingredients and recipe pairs across several meals', () => {
    const recipes = [
      recipe({ id: 'stir-fry', title: 'Chicken Stir Fry', ingredients: ['2 cups chicken breast', '1 cup bell pepper', '2 cups rice', '1 tsp salt'], instructions: ['Stir-fry chicken and pepper; serve over rice.'] }),
      recipe({ id: 'fajitas', title: 'Chicken Fajitas', cuisine: 'Mexican', ingredients: ['2 cups chicken breast', '1 cup bell pepper', '8 tortillas', '1 tsp salt'], instructions: ['Sear chicken and peppers; serve in tortillas.'] }),
      recipe({ id: 'rice', title: 'Spanish Rice', category: 'Side Dish', ingredients: ['2 cups rice', '1 cup tomato', '1 tsp salt'], instructions: ['Simmer rice with tomato.'] }),
    ];
    const capability = createShisoVaultCapability(sourceFor(recipes));
    const result = capability.investigateRecipes!({ mode: 'shared' });
    expect(result.termination).toBe('complete');
    expect(result.coverage_complete).toBe(true);
    expect(result.shared_ingredients?.some((group) => group.ingredient === 'chicken breast')).toBe(true);
    expect(result.shared_ingredients?.some((group) => group.ingredient === 'bell pepper')).toBe(true);
    expect(result.shared_ingredients?.some((group) => group.ingredient === 'salt')).toBe(false);
    expect(result.pairs?.some((pair) => pair.recipe_ids.includes('stir-fry') && pair.recipe_ids.includes('fajitas'))).toBe(true);
    expect(result.recipe_summaries?.map((entry) => entry.id).sort()).toEqual(['fajitas', 'rice', 'stir-fry']);
    for (const summary of result.recipe_summaries ?? []) {
      expect(summary.ingredient_preview.length).toBeGreaterThan(0);
      expect(summary.recipe_revision).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it('discloses exhausted shared matches when only generic pantry ingredients overlap', () => {
    const recipes = [
      recipe({ id: 'a', title: 'Salt Oil Chicken', ingredients: ['2 cups chicken breast', '1 tsp salt', '1 tbsp olive oil'], instructions: ['Cook.'] }),
      recipe({ id: 'b', title: 'Salt Oil Rice', ingredients: ['2 cups rice', '1 tsp salt', '1 tbsp olive oil'], instructions: ['Cook.'] }),
    ];
    const capability = createShisoVaultCapability(sourceFor(recipes));
    const result = capability.investigateRecipes!({ mode: 'shared' });
    expect(result.termination).toBe('exhausted_matches');
    expect(result.shared_ingredients).toEqual([]);
    expect(result.pairs).toEqual([]);
  });

  it('reports partial coverage for a larger collection without misrepresenting it as complete', () => {
    const count = SHISO_LIMITS.maxVaultInvestigationScan + 1;
    const many = Array.from({ length: count }, (_, index) => recipe({
      id: `bulk-${index}`,
      title: index < 3 ? `Chicken Bulk ${index}` : `Bulk Recipe ${index}`,
      ingredients: ['2 cups chicken breast', '1 cup rice'],
      instructions: ['Cook.'],
    }));
    const capability = createShisoVaultCapability(sourceFor(many));
    const result = capability.investigateRecipes!({ mode: 'compare', query: 'chicken', field: 'title', limit: 5 });
    expect(result.total_recipes).toBe(count);
    expect(result.scanned_recipes).toBe(SHISO_LIMITS.maxVaultInvestigationScan);
    expect(result.scan_complete).toBe(false);
    expect(result.coverage_complete).toBe(false);
    expect(result.termination).toBe('partial');
    expect(result.truncated).toBe(true);
    expect(result.included_recipes).toBe(3);
  });

  it('reports partial shared-ingredient coverage for a larger collection without claiming completeness', () => {
    const count = SHISO_LIMITS.maxVaultInvestigationScan + 1;
    const many = Array.from({ length: count }, (_, index) => recipe({
      id: `shared-bulk-${index}`,
      title: `Shared Bulk ${index}`,
      ingredients: ['2 cups chicken breast', '2 cups rice'],
      instructions: ['Cook.'],
    }));
    const capability = createShisoVaultCapability(sourceFor(many));
    const result = capability.investigateRecipes!({ mode: 'shared' });
    expect(result.total_recipes).toBe(count);
    expect(result.scanned_recipes).toBe(SHISO_LIMITS.maxVaultInvestigationScan);
    expect(result.scan_complete).toBe(false);
    expect(result.coverage_complete).toBe(false);
    expect(result.termination).toBe('partial');
    expect(result.truncated).toBe(true);
    expect(result.recipe_summaries?.length).toBeLessThanOrEqual(SHISO_LIMITS.maxVaultInvestigationRecipeSummaries);
    expect(result.shared_ingredients?.[0]?.omitted_recipe_count).toBeGreaterThan(0);
    expect(result.message).toContain('Coverage is incomplete');
  });

  it('honors cancellation, Vault switching and read failures without returning stale evidence', () => {
    const recipes = chickenVault();
    const capability = createShisoVaultCapability(sourceFor(recipes));
    const controller = new AbortController();
    controller.abort();
    const cancelled = capability.investigateRecipes!({ mode: 'compare', query: 'chicken' }, controller.signal);
    expect(cancelled.termination).toBe('cancelled');
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.recipes).toBeUndefined();

    let identity = 'vault-before';
    let calls = 0;
    const switching = createShisoVaultCapability(sourceFor(recipes, {
      getIdentity: () => ({ id: identity, source: 'personal' }),
      getRecipes: () => {
        calls += 1;
        identity = 'vault-after';
        return recipes;
      },
    }));
    const switched = switching.investigateRecipes!({ mode: 'compare', query: 'chicken' });
    expect(calls).toBe(1);
    expect(switched.termination).toBe('changed_source');
    expect(switched.changed_source).toBe(true);
    expect(switched.recipes).toBeUndefined();

    const failing = createShisoVaultCapability(sourceFor(recipes, {
      getRecipes: () => { throw new Error('read failure'); },
    }));
    const failed = failing.investigateRecipes!({ mode: 'compare', query: 'chicken' });
    expect(failed.termination).toBe('read_failed');
    expect(failed.read_failed).toBe(true);
    expect(failed.recipes).toBeUndefined();

    const midController = new AbortController();
    const aborting = createShisoVaultCapability(sourceFor(recipes, {
      getRecipes: () => {
        midController.abort();
        return recipes;
      },
    }));
    const midCancelled = aborting.investigateRecipes!({ mode: 'compare', query: 'chicken' }, midController.signal);
    expect(midCancelled.termination).toBe('cancelled');
    expect(midCancelled.recipes).toBeUndefined();
  });

  it('executes through the closed SHISO tool and maps failures truthfully', () => {
    const capability = createShisoVaultCapability(sourceFor(chickenVault()));
    const context = toolContextFor(capability);
    const observation = executeShisoTool(
      { tool: 'investigate_vault_recipes', mode: 'compare', query: 'chicken', limit: 5 },
      context,
    ) as ShisoObservation;
    expect(observation.ok).toBe(true);
    if (!observation.ok) throw new Error('expected compare success');
    expect(observation.tool).toBe('investigate_vault_recipes');
    expect(observation.summary).toContain('Compared 5 recipe(s)');
    expect(observation.data['termination']).toBe('complete');

    const missing = executeShisoTool(
      { tool: 'investigate_vault_recipes', mode: 'similar', source_recipe_id: 'absent' },
      context,
    ) as ShisoObservation;
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error('expected missing source failure');
    expect((missing as Extract<ShisoObservation, { ok: false }>).code).toBe('vault_recipe_not_found');

    const cancelledContext = toolContextFor(capability);
    const controller = new AbortController();
    controller.abort();
    const cancelled = executeShisoTool(
      { tool: 'investigate_vault_recipes', mode: 'shared' },
      cancelledContext,
      controller.signal,
    ) as ShisoObservation;
    expect(cancelled.ok).toBe(false);
    if (cancelled.ok) throw new Error('expected cancellation failure');
    expect((cancelled as Extract<ShisoObservation, { ok: false }>).code).toBe('investigation_cancelled');

    const failing = createShisoVaultCapability(sourceFor(chickenVault(), {
      getRecipes: () => { throw new Error('read failure'); },
    }));
    const failed = executeShisoTool(
      { tool: 'investigate_vault_recipes', mode: 'shared' },
      toolContextFor(failing),
    ) as ShisoObservation;
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error('expected read failure');
    expect((failed as Extract<ShisoObservation, { ok: false }>).code).toBe('vault_read_failed');

    let identity = 'vault-a';
    const switching = createShisoVaultCapability(sourceFor(chickenVault(), {
      getIdentity: () => ({ id: identity, source: 'personal' }),
      getRecipes: () => {
        identity = 'vault-b';
        return chickenVault();
      },
    }));
    const switched = executeShisoTool(
      { tool: 'investigate_vault_recipes', mode: 'compare', query: 'chicken' },
      toolContextFor(switching),
    ) as ShisoObservation;
    expect(switched.ok).toBe(false);
    if (switched.ok) throw new Error('expected Vault-change failure');
    expect((switched as Extract<ShisoObservation, { ok: false }>).code).toBe('vault_changed');
  });

  it('closes the tool vocabulary, schema and prompt guidance without adding mutation authority', () => {
    expect(SHISO_TOOL_NAMES).toContain('investigate_vault_recipes');
    expect(SHISO_TOOL_NAMES).toHaveLength(35);
    expect(JSON.stringify(SHISO_DECISION_SCHEMA)).toContain('investigate_vault_recipes');
    expect(JSON.stringify(SHISO_DECISION_SCHEMA)).toContain('source_recipe_id');
    expect(JSON.stringify(SHISO_DECISION_SCHEMA)).toContain('similar');
    expect(SHISO_SYSTEM_PROMPT).toContain('investigate_vault_recipes');
    const parsed = parseShisoDecision({
      kind: 'tool_request',
      tool: 'investigate_vault_recipes',
      args: { mode: 'compare', query: 'chicken', limit: 5 },
    });
    expect(parsed).toMatchObject({
      kind: 'tool_request',
      tool: 'investigate_vault_recipes',
      args: { tool: 'investigate_vault_recipes', mode: 'compare', query: 'chicken', field: 'all', limit: 5 },
    });
    const parsedSimilar = parseShisoDecision({
      kind: 'tool_request',
      tool: 'investigate_vault_recipes',
      args: { mode: 'similar', source_recipe_id: 'caesar' },
    });
    expect(parsedSimilar).toMatchObject({
      kind: 'tool_request',
      args: { mode: 'similar', source_recipe_id: 'caesar', field: 'all' },
    });
    const invalid = parseShisoDecision({
      kind: 'tool_request',
      tool: 'investigate_vault_recipes',
      args: { mode: 'compare' },
    });
    expect(invalid).toMatchObject({ kind: 'tool_request', tool: 'investigate_vault_recipes' });
    const observation = executeShisoTool(
      { tool: 'investigate_vault_recipes', mode: 'compare' } as never,
      toolContextFor(createShisoVaultCapability(sourceFor(chickenVault()))),
    ) as ShisoObservation;
    expect(observation.ok).toBe(false);
    if (!observation.ok) expect((observation as Extract<ShisoObservation, { ok: false }>).code).toBe('invalid_arguments');
  });

  it('captures five recipes and relationship evidence in the bounded task-evidence ledger', async () => {
    const capability = createShisoVaultCapability(sourceFor(chickenVault()));
    const observation = executeShisoTool(
      { tool: 'investigate_vault_recipes', mode: 'compare', query: 'chicken', limit: 5 },
      toolContextFor(capability),
    ) as ShisoObservationOk;
    expect(observation.ok).toBe(true);
    const store = createShisoTaskEvidenceStore();
    captureShisoTaskEvidence(store, observation);
    expect(store.recipes.size).toBe(5);
    const serialized = serializeShisoTaskEvidence(store);
    expect(serialized.length).toBeGreaterThan(0);
    expect(serialized.length).toBeLessThanOrEqual(SHISO_LIMITS.maxTaskEvidenceChars);
    const ledger = parseLedger(serialized);
    expect(typeof ledger['x']).toBe('string');
    expect(String(ledger['x'])).toContain('VAULT INVESTIGATION EVIDENCE');
    expect(String(ledger['x'])).toContain('shared meaningful ingredients');
    expect((ledger['r'] as unknown[]).length).toBe(5);
    const rendered = renderShisoTaskEvidence(store);
    expect(rendered).toContain('Lemon Herb Roast Chicken');
    expect(rendered).toContain('Chicken Parmesan');
    expect(rendered).toContain('Simmer with curry paste and coconut milk.');
    expect(rendered).toContain('shared meaningful ingredients');
    expect(rendered.length).toBeLessThanOrEqual(SHISO_LIMITS.maxTaskEvidenceChars);
    expect(renderShisoUserTaskEvidence(store)).toContain('Vault investigation (compare)');
  });

  it('completes a five-recipe compare task through the conversation loop and preserves evidence on budget exhaustion', async () => {
    const capability = createShisoVaultCapability(sourceFor(chickenVault()));
    const calls: Array<Record<string, unknown>> = [];
    let step = 0;
    const network = {
      post: async (_path: string, body?: unknown) => {
        const sent = JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>;
        calls.push(sent);
        if (step === 0) {
          step += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'investigate_vault_recipes',
              args: { tool: 'investigate_vault_recipes', mode: 'compare', query: 'chicken', limit: 5 },
              model_invocations_used: 1,
              tool_calls_used: 0,
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: { ok: true, kind: 'reply', text: 'Compared the five chicken recipes from their actual ingredients and methods.', proposals: [], model_invocations_used: 2, tool_calls_used: 1 },
        };
      },
    } as unknown as NetworkAdapter;
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          recipe: null,
          nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
          recipeKey: null,
          sessionIdentity: null,
        },
        toolContext: toolContextFor(capability),
      },
      initialShisoConversation(),
      'Compare five chicken recipes from my Vault, explaining their cooking techniques and flavor profiles.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['investigate_vault_recipes']);
    expect(calls).toHaveLength(2);
    expect(calls[0]!['available_tools']).toContain('investigate_vault_recipes');
    const taskEvidence = String(calls[1]!['task_evidence'] ?? '');
    expect(taskEvidence).toContain('Lemon Herb Roast Chicken');
    expect(taskEvidence).toContain('Chicken Parmesan');
    expect(taskEvidence).toContain('VAULT INVESTIGATION EVIDENCE');
    expect(taskEvidence).toContain('Simmer with curry paste and coconut milk.');

    let failStep = 0;
    const budgetNetwork = {
      post: async () => {
        if (failStep === 0) {
          failStep += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'investigate_vault_recipes',
              args: { tool: 'investigate_vault_recipes', mode: 'compare', query: 'chicken', limit: 5 },
              model_invocations_used: 1,
              tool_calls_used: 0,
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: { ok: false, code: 'budget_exhausted', message: 'Reasoning budget exhausted.' },
        };
      },
    } as unknown as NetworkAdapter;
    const exhausted = await runShisoConversationTurn(
      {
        network: budgetNetwork,
        context: {
          recipe: null,
          nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
          recipeKey: null,
          sessionIdentity: null,
        },
        toolContext: toolContextFor(capability),
      },
      initialShisoConversation(),
      'Compare five chicken recipes from my Vault.',
    );
    expect(exhausted.ok).toBe(true);
    expect(exhausted.message).toContain('What SHISO already verified');
    expect(exhausted.message).toContain('Lemon Herb Roast Chicken');
    expect(exhausted.message).toContain('Chicken Parmesan');
    expect(exhausted.message).toContain('Shared ingredients');
  });
});
