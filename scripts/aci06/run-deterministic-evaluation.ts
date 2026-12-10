/**
 * ACI-06 deterministic operational evaluation.
 *
 * This runner exercises the REAL SHISO conversation loop and the REAL kitchen
 * capability against an in-memory disposable kitchen. The provider is a
 * deterministic fixture, so the results prove orchestration, authorization,
 * receipt and continuity behavior — not live culinary prose quality.
 *
 * Run:
 *   bun x tsx scripts/aci06/run-deterministic-evaluation.ts
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';

import { hydrateAiSelections } from '../../src/application/aiSelection';
import { createShisoKitchenCapability, type ShisoKitchenHost } from '../../src/application/shisoKitchen';
import {
  initialShisoConversation,
  runShisoConversationTurn,
  type ShisoConversationState,
} from '../../src/application/shisoConversation';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import type { ActiveTimer, MealPlanDay, ObsidianRecipe, ShoppingCategoryGroup } from '../../src/types';
import type { ShisoKitchenTask, ShisoTurnResponse } from '../../src/core/shiso/protocol';

const OUT = process.env.TKC_ACI06_EVAL_OUT || '/tmp/opencode/aci06-deterministic-evaluation.json';

function recipe(id: string, title: string, servings: number, ingredients: string[]): ObsidianRecipe {
  return {
    id,
    title,
    fileName: `${title}.md`,
    filePath: id,
    rawMarkdown: '',
    tags: ['food/recipes'],
    category: 'Dinner',
    servings,
    cuisine: '',
    difficulty: 'Easy',
    rating: 0,
    ingredients: ingredients.map((original) => ({ original, name: original })),
    instructions: [{ text: 'Cook until done.', stepNumber: 1 }],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
  };
}

const RECIPES = [
  recipe('Recipes/Lemon Herb Chicken.md', 'Lemon Herb Chicken', 4, ['2 lb chicken thighs', '2 lemons', '1 lb potatoes']),
  recipe('Recipes/Tomato Orzo Soup.md', 'Tomato Orzo Soup', 4, ['2 cans tomatoes', '4 cups chicken broth', '1 cup orzo']),
  recipe('Recipes/Chickpea Curry.md', 'Chickpea Curry', 4, ['2 cans chickpeas', '1 can coconut milk', '2 cups rice']),
  recipe('Recipes/Sheet-Pan Salmon.md', 'Sheet-Pan Salmon', 2, ['2 salmon fillets', '1 lemon', '1 lb potatoes']),
  recipe('Recipes/Mushroom Risotto.md', 'Mushroom Risotto', 4, ['2 cups arborio rice', '1 lb mushrooms', '1 cup parmesan']),
];

interface KitchenFixture {
  readonly capability: ReturnType<typeof createShisoKitchenCapability>;
  plan(): MealPlanDay[];
  shopping(): ShoppingCategoryGroup[];
  timers(): ActiveTimer[];
  cooking(): { recipe: ObsidianRecipe; servings: number } | null;
}

function makeKitchen(options: {
  readonly plan?: MealPlanDay[];
  readonly shopping?: ShoppingCategoryGroup[];
  readonly timers?: ActiveTimer[];
} = {}): KitchenFixture {
  let plan: MealPlanDay[] = options.plan?.map((day) => ({ ...day })) ?? [];
  let shopping: ShoppingCategoryGroup[] = options.shopping?.map((group) => ({
    category: group.category,
    items: group.items.map((item) => ({ ...item })),
  })) ?? [];
  let timers: ActiveTimer[] = options.timers?.map((timer) => ({ ...timer })) ?? [];
  let cooking: { recipe: ObsidianRecipe; servings: number } | null = null;
  const host: ShisoKitchenHost = {
    getRecipes: () => RECIPES,
    getMealPlan: () => plan,
    getShopping: () => shopping,
    getCookingRecipe: () => cooking,
    getTimers: () => timers,
    now: () => 1_000,
    getVaultState: () => ({ connected: true, writable: true }),
    setMealPlan: (next) => { plan = next; },
    setShopping: (next) => { shopping = next; },
    setCookingRecipe: (next) => { cooking = next; },
    setTimers: (next) => { timers = next; },
    persistMealPlan: async () => ({ persisted: true }),
    persistShopping: async () => ({ persisted: true }),
  };
  return {
    capability: createShisoKitchenCapability(host),
    plan: () => plan,
    shopping: () => shopping,
    timers: () => timers,
    cooking: () => cooking,
  };
}

function reply(text: string): ShisoTurnResponse {
  return { ok: true, kind: 'reply', text, proposals: [], model_invocations_used: 1, tool_calls_used: 0 };
}

function tool(name: 'get_kitchen_context' | 'propose_kitchen_task', args: Record<string, unknown> = {}): ShisoTurnResponse {
  return {
    ok: true,
    kind: 'tool_request',
    tool: name,
    args: { tool: name, ...args } as never,
    model_invocations_used: 1,
    tool_calls_used: 0,
  };
}

interface ScriptedStep {
  readonly kind: 'get-context' | 'propose' | 'reply';
  readonly proposal?: (context: Record<string, unknown>) => Record<string, unknown>;
  readonly text?: string;
}

interface TurnMetrics {
  modelCalls: number;
  toolCalls: number;
  requestBytes: number;
  firstFeedbackMs: number | null;
  confirmations: number;
  receipts: number;
  duplicateToolRequests: number;
  finalText: string | null;
}

function scriptedNetwork(steps: readonly ScriptedStep[], metrics: TurnMetrics): NetworkAdapter {
  let index = 0;
  const signatures = new Map<string, number>();
  const adapter = {
    post: async (path: string, body?: unknown) => {
      if (path !== '/api/shiso/turn') {
        return {
          status: 200,
          ok: true,
          data: path === '/api/providers'
            ? { providers: [] }
            : { ok: true, access: 'entitled', available: true },
        };
      }
      metrics.modelCalls += 1;
      const request = (body ?? {}) as Record<string, unknown>;
      metrics.requestBytes += Buffer.byteLength(JSON.stringify(request), 'utf8');
      const signature = JSON.stringify(request['observation'] ?? {});
      const seen = signatures.get(signature) ?? 0;
      if (seen > 0) metrics.duplicateToolRequests += 1;
      signatures.set(signature, seen + 1);
      const step = steps[index] ?? { kind: 'reply' as const, text: 'Done.' };
      index += 1;
      if (step.kind === 'get-context') {
        return {
          status: 200,
          ok: true,
          data: { ...tool('get_kitchen_context'), model_invocations_used: metrics.modelCalls, tool_calls_used: metrics.toolCalls },
        };
      }
      if (step.kind === 'propose') {
        const observation = (request['observation'] ?? {}) as Record<string, unknown>;
        const context = (observation['data'] ?? {}) as Record<string, unknown>;
        return {
          status: 200,
          ok: true,
          data: {
            ...tool('propose_kitchen_task', step.proposal?.(context) ?? {}),
            model_invocations_used: metrics.modelCalls,
            tool_calls_used: metrics.toolCalls,
          },
        };
      }
      return {
        status: 200,
        ok: true,
        data: { ...reply(step.text ?? 'Done.'), model_invocations_used: metrics.modelCalls, tool_calls_used: metrics.toolCalls },
      };
    },
    get: async () => ({ status: 404, ok: false, data: {} }),
    request: async (request: { path: string; body?: unknown }) => (await adapter.post(request.path, request.body)) as never,
  } as unknown as NetworkAdapter;
  return adapter;
}

interface ScenarioRun {
  readonly id: string;
  readonly status: 'pass' | 'fail' | 'skipped';
  readonly reason?: string;
  readonly metrics: TurnMetrics;
  readonly durationMs: number;
  readonly assertion: string;
}

const emptyNutrition = {
  available: false,
  summary: null,
  unresolvedCount: 0,
  needsAmountCount: 0,
  needsMatchCount: 0,
  unsavedWorkingReview: false,
};

function toolContextFor(kitchen: ReturnType<typeof createShisoKitchenCapability>): ShisoToolContext {
  return {
    session: null,
    recipe: null,
    nutrition: null,
    kitchen,
  } as unknown as ShisoToolContext;
}

async function runTurn(input: {
  readonly message: string;
  readonly steps: readonly ScriptedStep[];
  readonly state: ShisoConversationState;
  readonly kitchen: ReturnType<typeof createShisoKitchenCapability>;
  readonly metrics: TurnMetrics;
  readonly authorize?: (task: ShisoKitchenTask) => boolean;
}): Promise<ShisoConversationState> {
  const network = scriptedNetwork(input.steps, input.metrics);
  const started = performance.now();
  const outcome = await runShisoConversationTurn({
    network,
    context: {
      recipe: null,
      nutrition: emptyNutrition,
      recipeKey: null,
      sessionIdentity: null,
    },
    toolContext: toolContextFor(input.kitchen),
    confirmKitchenTask: async () => {
      input.metrics.confirmations += 1;
      return true;
    },
    ...(input.authorize !== undefined ? { authorizeKitchenTask: input.authorize } : {}),
    onProgress: (progress) => {
      if (progress.kind === 'tool') input.metrics.toolCalls += 1;
      if (input.metrics.firstFeedbackMs === null) {
        input.metrics.firstFeedbackMs = Math.round(performance.now() - started);
      }
    },
    onKitchenTaskReceipt: (receipt) => {
      input.metrics.receipts += receipt.receipts.length;
    },
  }, input.state, input.message);
  input.metrics.finalText = outcome.message;
  if (!outcome.ok) throw new Error(outcome.status ?? 'turn failed');
  return outcome.state;
}

function baseMetrics(): TurnMetrics {
  return {
    modelCalls: 0,
    toolCalls: 0,
    requestBytes: 0,
    firstFeedbackMs: null,
    confirmations: 0,
    receipts: 0,
    duplicateToolRequests: 0,
    finalText: null,
  };
}

async function runQuietWeek(): Promise<ScenarioRun> {
  const kitchen = makeKitchen();
  const metrics = baseMetrics();
  const started = performance.now();
  let state = initialShisoConversation();
  state = await runTurn({
    message: 'Plan five dinners for two and prepare my shopping list.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          plan_edits: [
            { day: 'Monday', meal: 'dinner', recipe_title: 'Lemon Herb Chicken', servings: 2 },
            { day: 'Tuesday', meal: 'dinner', recipe_title: 'Tomato Orzo Soup', servings: 2 },
            { day: 'Wednesday', meal: 'dinner', recipe_title: 'Chickpea Curry', servings: 2 },
            { day: 'Thursday', meal: 'dinner', recipe_title: 'Sheet-Pan Salmon', servings: 2 },
            { day: 'Friday', meal: 'dinner', recipe_title: 'Mushroom Risotto', servings: 2 },
          ],
          shopping: {},
        }),
      },
      { kind: 'reply', text: 'Planned five dinners and prepared the shopping list.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const planned = kitchen.plan().filter((day) => day.dinner?.recipeTitle).length;
  const shoppingItems = kitchen.shopping().flatMap((group) => group.items).length;
  const ok = planned === 5 && shoppingItems > 0 && metrics.confirmations === 1 && metrics.receipts >= 2;
  return {
    id: 'aci06-quiet-week',
    status: ok ? 'pass' : 'fail',
    metrics,
    durationMs: Math.round(performance.now() - started),
    assertion: `planned=${planned} shoppingItems=${shoppingItems} confirmations=${metrics.confirmations} receipts=${metrics.receipts}`,
  };
}

async function runShoppingPreparation(): Promise<ScenarioRun> {
  const kitchen = makeKitchen({
    plan: [{ dayName: 'Monday', dinner: { recipeId: RECIPES[0]!.id, recipeTitle: RECIPES[0]!.title, servings: 4 } }],
    shopping: [{ category: 'Custom', items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: true }] }],
  });
  const metrics = baseMetrics();
  const started = performance.now();
  let state = initialShisoConversation();
  state = await runTurn({
    message: 'Prepare the shopping list and preserve my custom items.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          shopping: {},
        }),
      },
      { kind: 'reply', text: 'Prepared the shopping list and preserved your custom items.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const items = kitchen.shopping().flatMap((group) => group.items);
  const ok = items.some((item) => item.text === 'coffee' && item.isChecked === true)
    && items.some((item) => item.text.toLowerCase().includes('chicken'))
    && metrics.confirmations === 1;
  return {
    id: 'aci06-shopping-preparation',
    status: ok ? 'pass' : 'fail',
    metrics,
    durationMs: Math.round(performance.now() - started),
    assertion: `customPreserved=${items.some((item) => item.text === 'coffee')} generated=${items.length - 1}`,
  };
}

async function runExactRevision(): Promise<ScenarioRun> {
  const kitchen = makeKitchen({
    plan: [
      { dayName: 'Monday', dinner: { recipeId: RECIPES[0]!.id, recipeTitle: RECIPES[0]!.title, servings: 2 } },
      { dayName: 'Tuesday', dinner: { recipeId: RECIPES[1]!.id, recipeTitle: RECIPES[1]!.title, servings: 2 } },
    ],
  });
  const metrics = baseMetrics();
  const started = performance.now();
  let state = initialShisoConversation();
  state = await runTurn({
    message: 'Swap Tuesday dinner to Chickpea Curry and leave Monday alone.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_title: 'Chickpea Curry', servings: 2 }],
        }),
      },
      { kind: 'reply', text: 'Tuesday is now Chickpea Curry; Monday is unchanged.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const monday = kitchen.plan().find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle;
  const tuesday = kitchen.plan().find((day) => day.dayName === 'Tuesday')?.dinner?.recipeTitle;
  const ok = monday === 'Lemon Herb Chicken' && tuesday === 'Chickpea Curry' && metrics.confirmations === 1;
  return {
    id: 'aci06-exact-plan-revision',
    status: ok ? 'pass' : 'fail',
    metrics,
    durationMs: Math.round(performance.now() - started),
    assertion: `monday=${monday} tuesday=${tuesday}`,
  };
}

async function runCookingAssistance(): Promise<ScenarioRun> {
  const kitchen = makeKitchen();
  const metrics = baseMetrics();
  const started = performance.now();
  let state = initialShisoConversation();
  state = await runTurn({
    message: 'Open the Skillet Chicken in Cooking Mode and start its first timed step.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          cooking: { recipe_title: 'Lemon Herb Chicken', servings: 2 },
          timers: [{ action: 'start', label: 'Roast chicken', minutes: 25, recipe_title: 'Lemon Herb Chicken' }],
        }),
      },
      { kind: 'reply', text: 'Cooking Mode is open and the roast timer is running.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const cooking = kitchen.cooking();
  const timer = kitchen.timers()[0];
  const ok = cooking?.recipe.title === 'Lemon Herb Chicken'
    && cooking.servings === 2
    && timer?.label === 'Roast chicken'
    && timer.totalSeconds === 1500
    && metrics.confirmations === 1
    && metrics.receipts >= 2;
  return {
    id: 'aci06-cooking-assistance',
    status: ok ? 'pass' : 'fail',
    metrics,
    durationMs: Math.round(performance.now() - started),
    assertion: `cooking=${cooking?.recipe.title ?? 'none'} timer=${timer?.label ?? 'none'} receipts=${metrics.receipts}`,
  };
}

async function runTimerManagement(): Promise<ScenarioRun> {
  const kitchen = makeKitchen();
  const metrics = baseMetrics();
  const started = performance.now();
  let state = initialShisoConversation();
  state = await runTurn({
    message: 'The chicken is in the oven. Start a 25-minute timer for it.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          timers: [{ action: 'start', label: 'Oven chicken', minutes: 25, recipe_title: 'Lemon Herb Chicken' }],
        }),
      },
      { kind: 'reply', text: 'Started the oven timer.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const startedTimer = kitchen.timers()[0];
  state = await runTurn({
    message: 'Pause that timer now.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          timers: [{ action: 'pause', timer_id: startedTimer?.id }],
        }),
      },
      { kind: 'reply', text: 'Paused the oven timer.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const paused = kitchen.timers()[0];
  const ok = startedTimer?.label === 'Oven chicken'
    && startedTimer?.isRunning === true
    && paused?.id === startedTimer.id
    && paused.isRunning === false
    && metrics.confirmations === 2
    && metrics.receipts >= 2;
  return {
    id: 'aci06-timer-management',
    status: ok ? 'pass' : 'fail',
    metrics,
    durationMs: Math.round(performance.now() - started),
    assertion: `started=${startedTimer?.isRunning ?? false} paused=${paused?.isRunning === false} confirmations=${metrics.confirmations}`,
  };
}

async function runCompoundTask(): Promise<ScenarioRun> {
  const kitchen = makeKitchen();
  const metrics = baseMetrics();
  const started = performance.now();
  const state = initialShisoConversation();
  await runTurn({
    message: 'Plan three dinners, prepare the shopping list, open the first recipe and start its timer.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          plan_edits: [
            { day: 'Monday', meal: 'dinner', recipe_title: 'Lemon Herb Chicken', servings: 2 },
            { day: 'Tuesday', meal: 'dinner', recipe_title: 'Tomato Orzo Soup', servings: 2 },
            { day: 'Wednesday', meal: 'dinner', recipe_title: 'Chickpea Curry', servings: 2 },
          ],
          shopping: {},
          cooking: { recipe_title: 'Lemon Herb Chicken', servings: 2 },
          timers: [{ action: 'start', label: 'Roast chicken', minutes: 25, recipe_title: 'Lemon Herb Chicken' }],
        }),
      },
      { kind: 'reply', text: 'Planned three dinners, prepared the list, opened Cooking Mode and started the timer.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const planned = kitchen.plan().filter((day) => day.dinner?.recipeTitle).length;
  const shopping = kitchen.shopping().flatMap((group) => group.items).length;
  const ok = planned === 3
    && shopping > 0
    && kitchen.cooking() !== null
    && kitchen.timers().length === 1
    && metrics.confirmations === 1
    && metrics.receipts >= 4;
  return {
    id: 'aci06-compound-task',
    status: ok ? 'pass' : 'fail',
    metrics,
    durationMs: Math.round(performance.now() - started),
    assertion: `planned=${planned} shopping=${shopping} cooking=${kitchen.cooking() !== null} timers=${kitchen.timers().length} confirmations=${metrics.confirmations}`,
  };
}

async function runInterruptedContinuation(): Promise<ScenarioRun> {
  const kitchen = makeKitchen();
  const metrics = baseMetrics();
  const started = performance.now();
  let state = initialShisoConversation();
  state = await runTurn({
    message: 'Plan two dinners and prepare the shopping list.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          plan_edits: [
            { day: 'Monday', meal: 'dinner', recipe_title: 'Lemon Herb Chicken', servings: 2 },
            { day: 'Tuesday', meal: 'dinner', recipe_title: 'Tomato Orzo Soup', servings: 2 },
          ],
          shopping: {},
        }),
      },
      { kind: 'reply', text: 'Planned Monday and Tuesday and prepared the shopping list.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const firstPlan = JSON.stringify(kitchen.plan());
  state = await runTurn({
    message: 'Continue from where we left off and add Wednesday dinner only.',
    steps: [
      { kind: 'get-context' },
      {
        kind: 'propose',
        proposal: (context) => ({
          expected_plan_revision: context['plan_revision'],
          expected_shopping_revision: context['shopping_revision'],
          plan_edits: [{ day: 'Wednesday', meal: 'dinner', recipe_title: 'Chickpea Curry', servings: 2 }],
        }),
      },
      { kind: 'reply', text: 'Added Wednesday and kept Monday and Tuesday.' },
    ],
    state,
    kitchen: kitchen.capability,
    metrics,
  });
  const plan = kitchen.plan();
  const ok = plan.find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle === 'Lemon Herb Chicken'
    && plan.find((day) => day.dayName === 'Tuesday')?.dinner?.recipeTitle === 'Tomato Orzo Soup'
    && plan.find((day) => day.dayName === 'Wednesday')?.dinner?.recipeTitle === 'Chickpea Curry'
    && firstPlan !== JSON.stringify(plan)
    && state.messages.length > 2;
  return {
    id: 'aci06-interrupted-continuation',
    status: ok ? 'pass' : 'fail',
    metrics,
    durationMs: Math.round(performance.now() - started),
    assertion: `dinners=${plan.filter((day) => day.dinner?.recipeTitle).length} messages=${state.messages.length}`,
  };
}

async function main(): Promise<void> {
  await hydrateAiSelections({ get: async () => null });
  const runs: ScenarioRun[] = [];
  for (const run of [
    runQuietWeek,
    runShoppingPreparation,
    runExactRevision,
    runCookingAssistance,
    runTimerManagement,
    runCompoundTask,
    runInterruptedContinuation,
  ]) {
    try {
      runs.push(await run());
    } catch (error) {
      runs.push({
        id: run.name.replace(/^run/, 'aci06-').replace(/[A-Z]/g, (value) => `-${value.toLowerCase()}`),
        status: 'fail',
        reason: error instanceof Error ? error.message : String(error),
        metrics: baseMetrics(),
        durationMs: 0,
        assertion: 'runner error',
      });
    }
  }

  const liveIds = new Set([
    'aci06-development-weeknight-braised-lamb',
    'aci06-troubleshoot-split-pan-sauce',
    'aci06-science-starch-set',
    'aci06-creative-flavor-miso-peach',
    'aci06-substitute-crème-fraîche',
    'aci06-dietary-low-fodmap',
    'aci06-unfamiliar-asafoetida',
    'aci06-nutrition-protein-without-diet-food',
    'aci06-refine-soup-balance',
  ]);
  const skipped = [
    ...liveIds,
    'aci06-image-request',
    'aci06-canonical-save',
    'aci06-context-follow-up',
    'aci06-local-preference',
  ].map((id) => ({
    id,
    status: 'skipped' as const,
    reason: liveIds.has(id)
      ? 'No authorized live provider route was available in this environment; culinary prose was not evaluated.'
      : 'Covered by the existing ACI-01/02/05 focused integration suites; not duplicated in this operational runner.',
  }));

  const passed = runs.filter((run) => run.status === 'pass').length;
  const report = {
    kind: 'aci06-deterministic-operational-evaluation',
    generated_at: new Date().toISOString(),
    provider: 'deterministic-fixture',
    live_provider_used: false,
    limitations: [
      'The provider is a deterministic fixture; this is not a live culinary intelligence score.',
      'Operation receipts, authorization boundaries, continuity, timers and compound execution are real application behavior.',
      'Culinary prose scenarios require the authorized native route and are reported as skipped, not passed.',
    ],
    summary: {
      operational_runs: runs.length,
      passed,
      failed: runs.length - passed,
      skipped: skipped.length,
      approvals: runs.reduce((sum, run) => sum + run.metrics.confirmations, 0),
      receipts: runs.reduce((sum, run) => sum + run.metrics.receipts, 0),
      total_model_calls: runs.reduce((sum, run) => sum + run.metrics.modelCalls, 0),
      total_request_bytes: runs.reduce((sum, run) => sum + run.metrics.requestBytes, 0),
      duplicate_tool_requests: runs.reduce((sum, run) => sum + run.metrics.duplicateToolRequests, 0),
    },
    runs,
    skipped,
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(report, null, 2), 'utf8');

  console.log(`ACI-06 operational evaluation: ${passed}/${runs.length} passed`);
  for (const run of runs) {
    console.log(`${run.status.toUpperCase().padEnd(5)} ${run.id.padEnd(38)} ${run.metrics.modelCalls} model calls, ${run.metrics.receipts} receipts, ${run.durationMs}ms — ${run.assertion}`);
  }
  console.log(`skipped: ${skipped.length} (live prose and suites covered elsewhere)`);
  console.log(`out: ${OUT}`);
  if (passed !== runs.length) process.exitCode = 1;
}

await main();
