/**
 * ACI-06 live culinary evaluation runner.
 *
 * This harness is deliberately gated. It uses ONLY the authorized native
 * ChatGPT plan route. It never falls back to Gemini/OpenRouter/OpenAI and never
 * makes a paid image request.
 *
 * Prerequisites:
 *   1. The native desktop app is running and exposes its ChatGPT plan bridge.
 *   2. The bridge endpoint JSON is available at
 *      TKC_ACI06_BRIDGE_ENDPOINT_FILE (default:
 *      /tmp/opencode/aci06-bridge-endpoint.json) with
 *      { ok: true, url, token, accountKey }.
 *   3. The owner separately authorized the live session:
 *      TKC_ACI06_LIVE_AUTHORIZED=1
 *
 * Run:
 *   TKC_ACI06_LIVE_AUTHORIZED=1 bun x tsx scripts/aci06/run-live-evaluation.ts
 *   bun x tsx scripts/aci06/grade-live-evaluation.ts
 *
 * Outputs raw model responses, actual tool observations, execution receipts,
 * timing, model/tool/research call counts, intervention count and disposable
 * Vault files. It does not claim human evaluation.
 */

import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { ACI06_EVALUATION_SCENARIOS, type Aci06Scenario } from './scenarios';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import type { ShisoKitchenHost } from '../../src/application/shisoKitchen';
import type { ActiveTimer, MealPlanDay, ObsidianRecipe, ShoppingCategoryGroup } from '../../src/types';
import type { ShisoKitchenAuthorityScopes } from '../../src/core/shiso/kitchenAuthority';

if (process.env.TKC_ACI06_LIVE_AUTHORIZED !== '1') {
  throw new Error(
    'Live ACI-06 evaluation requires explicit owner authorization. ' +
    'Set TKC_ACI06_LIVE_AUTHORIZED=1 only after the native ChatGPT plan bridge is running.',
  );
}

const endpointFile = process.env.TKC_ACI06_BRIDGE_ENDPOINT_FILE
  || '/tmp/opencode/aci06-bridge-endpoint.json';
let endpoint: { ok?: boolean; url?: string; token?: string; accountKey?: string };
try {
  endpoint = JSON.parse(readFileSync(endpointFile, 'utf8')) as typeof endpoint;
} catch {
  throw new Error(
    `The native ChatGPT plan bridge endpoint is unavailable (${endpointFile}). ` +
    'No live evaluation was run and no fallback provider was used.',
  );
}
if (endpoint.ok !== true || !endpoint.url || !endpoint.token || !endpoint.accountKey) {
  throw new Error('The native ChatGPT plan bridge endpoint is not ready. No fallback provider was used.');
}

process.env.TKC_DESKTOP_RUNTIME = '1';
process.env.TKC_CHATGPT_PLAN_BRIDGE_URL = endpoint.url;
process.env.TKC_CHATGPT_PLAN_BRIDGE_TOKEN = endpoint.token;

const { refreshChatGptPlanCatalog } = await import('../../server/ai/chatGptPlanBridge');
await refreshChatGptPlanCatalog({ maxAgeMs: 0 });
const { runShisoTurn } = await import('../../server/shiso/conversationTurn');
const { executeShisoTool } = await import('../../src/application/shisoTools');
const { createShisoKitchenCapability } = await import('../../src/application/shisoKitchen');
const { createShisoVaultCapability } = await import('../../src/application/shisoVaultCapabilities');
const {
  parseObsidianRecipeMarkdown,
  serializeMealPlanToMarkdown,
  serializeShoppingListToMarkdown,
} = await import('../../src/utils/markdownParser');
const { normalizeMealPlanDays } = await import('../../src/core/mealPlan');
const { executeKitchenTask } = await import('../../src/application/shisoKitchenTask');
const {
  autonomousScopesForTask,
  kitchenScopesCoverTask,
} = await import('../../src/core/shiso/kitchenAuthority');
const { researchCulinaryOnServer, CULINARY_RESEARCH_VERSION } = await import('../../server/culinaryResearch');

const MODEL = process.env.TKC_ACI06_MODEL || 'gpt-6-luna';
const MAX_MODEL_CALLS = Number(process.env.TKC_ACI06_MAX_MODEL_CALLS || 80);
const OUT = process.env.TKC_ACI06_LIVE_OUT || '/tmp/opencode/aci06-live-evaluation.json';
const ONLY = (process.env.TKC_ACI06_ONLY || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const selection = {
  kind: 'EXPLICIT_SELECTED',
  providerId: 'chatgpt-plan',
  modelId: MODEL,
  credentialSource: 'native_plan',
  accountKey: endpoint.accountKey,
} as const;

interface LiveRecipeFixture {
  readonly file: string;
  readonly markdown: string;
}

const RECIPE_FIXTURES: readonly LiveRecipeFixture[] = Object.freeze([
  {
    file: 'Lemon Herb Chicken.md',
    markdown: `---
title: "Lemon Herb Chicken"
tags: [food/recipes]
category: Dinner
cuisine: Mediterranean
servings: 4
---
# Lemon Herb Chicken
## Ingredients
- 2 lb chicken thighs
- 2 lemons
- 4 cloves garlic
- 2 tbsp olive oil
- 1 lb potatoes
- 1 bunch parsley
## Instructions
1. Heat the oven to 425F. Toss the chicken, potatoes, lemon, garlic and olive oil on a sheet pan.
2. Roast for 25 minutes, then rest for 5 minutes before serving.
`,
  },
  {
    file: 'Tomato Orzo Soup.md',
    markdown: `---
title: "Tomato Orzo Soup"
tags: [food/recipes]
category: Dinner
cuisine: Italian
servings: 4
---
# Tomato Orzo Soup
## Ingredients
- 2 cans tomatoes
- 4 cups chicken broth
- 1 cup orzo
- 1 onion
- 3 cloves garlic
- 2 tbsp olive oil
## Instructions
1. Soften the onion and garlic in olive oil.
2. Add tomatoes and broth, then simmer for 15 minutes.
3. Stir in the orzo and cook until tender.
`,
  },
  {
    file: 'Chickpea Curry.md',
    markdown: `---
title: "Chickpea Curry"
tags: [food/recipes]
category: Dinner
cuisine: Indian
servings: 4
---
# Chickpea Curry
## Ingredients
- 2 cans chickpeas
- 1 can coconut milk
- 1 onion
- 3 cloves garlic
- 1 tbsp ginger
- 2 tbsp curry powder
- 4 cups spinach
- 2 cups rice
## Instructions
1. Soften the onion, garlic and ginger.
2. Add the curry powder, chickpeas and coconut milk; simmer for 20 minutes.
3. Fold in the spinach and serve with rice.
`,
  },
  {
    file: 'Sheet-Pan Salmon.md',
    markdown: `---
title: "Sheet-Pan Salmon"
tags: [food/recipes]
category: Dinner
cuisine: Nordic
servings: 2
---
# Sheet-Pan Salmon
## Ingredients
- 2 salmon fillets
- 1 lemon
- 1 lb potatoes
- 2 tbsp olive oil
- 1 bunch dill
## Instructions
1. Roast the potatoes for 20 minutes.
2. Add the salmon and lemon; roast for 12 minutes.
3. Finish with dill.
`,
  },
  {
    file: 'Skillet Chicken.md',
    markdown: `---
title: "Skillet Chicken"
tags: [food/recipes]
category: Dinner
cuisine: American
servings: 2
---
# Skillet Chicken
## Ingredients
- 2 chicken thighs
- 1 tbsp olive oil
- 1 lemon
- 2 tbsp butter
- 1 sprig thyme
## Instructions
1. Sear the chicken skin-side down for 8 minutes.
2. Turn, add butter, lemon and thyme, and baste for 5 minutes.
3. Rest for 5 minutes before serving.
`,
  },
]);

interface Harness {
  readonly root: string;
  readonly recipes: ObsidianRecipe[];
  readonly kitchen: ReturnType<typeof createShisoKitchenCapability>;
  readonly vault: ReturnType<typeof createShisoVaultCapability>;
  readonly toolContext: ShisoToolContext;
  readonly plan: () => MealPlanDay[];
  readonly shopping: () => ShoppingCategoryGroup[];
  readonly cooking: () => { recipe: ObsidianRecipe; servings: number } | null;
  readonly timers: () => ActiveTimer[];
}

async function makeHarness(label: string): Promise<Harness> {
  const root = await mkdtemp(`/tmp/tkc-aci06-live-${label.replace(/[^a-z0-9-]/gi, '-').slice(0, 40)}-`);
  await mkdir(join(root, 'Recipes', 'Dinner'), { recursive: true });
  const recipes: ObsidianRecipe[] = [];
  for (const fixture of RECIPE_FIXTURES) {
    await writeFile(join(root, 'Recipes', 'Dinner', fixture.file), fixture.markdown, 'utf8');
    recipes.push(parseObsidianRecipeMarkdown(fixture.markdown, fixture.file, `Recipes/Dinner/${fixture.file}`));
  }
  let plan: MealPlanDay[] = normalizeMealPlanDays([]);
  let shopping: ShoppingCategoryGroup[] = [];
  let cooking: { recipe: ObsidianRecipe; servings: number } | null = null;
  let timers: ActiveTimer[] = [];
  await writeFile(join(root, 'Meal Plan.md'), serializeMealPlanToMarkdown(plan), 'utf8');
  await writeFile(join(root, 'Shopping List.md'), serializeShoppingListToMarkdown(shopping), 'utf8');
  const host: ShisoKitchenHost = {
    getRecipes: () => recipes,
    getMealPlan: () => plan,
    getShopping: () => shopping,
    getCookingRecipe: () => cooking,
    getTimers: () => timers,
    now: () => Date.now(),
    getVaultState: () => ({ connected: true, writable: true }),
    setMealPlan: (next) => { plan = next; },
    setShopping: (next) => { shopping = next; },
    setCookingRecipe: (next) => { cooking = next; },
    setTimers: (next) => { timers = next; },
    persistMealPlan: async (next) => {
      await writeFile(join(root, 'Meal Plan.md'), serializeMealPlanToMarkdown(next), 'utf8');
      return { persisted: true };
    },
    persistShopping: async (next) => {
      await writeFile(join(root, 'Shopping List.md'), serializeShoppingListToMarkdown(next), 'utf8');
      return { persisted: true };
    },
  };
  const kitchen = createShisoKitchenCapability(host);
  let selectedId: string | null = null;
  const vault = createShisoVaultCapability({
    getRecipes: () => recipes,
    getNoteCount: () => 0,
    getIdentity: () => ({ id: 'aci06-live-vault', source: 'personal' }),
    onSelectRecipe: (recipe) => { selectedId = recipe.id; },
  });
  const toolContext = {
    vault,
    kitchen,
    session: null,
    nutrition: null,
    researchCulinary: async (request: {
      question: string;
      aspects?: readonly string[];
      context?: string;
      signal?: AbortSignal;
    }) => {
      const result = await researchCulinaryOnServer({
        request_version: CULINARY_RESEARCH_VERSION,
        question: request.question,
        ...(request.aspects !== undefined ? { aspects: request.aspects } : {}),
        ...(request.context !== undefined ? { context: request.context } : {}),
      }, selection, request.signal);
      if (result.ok) return { ok: true as const, ...result };
      const failed = result as { code: string; message: string };
      return { ok: false as const, code: failed.code, message: failed.message, question: request.question };
    },
    get recipe() {
      const detail = selectedId ? vault.getRecipe(selectedId) : null;
      if (!detail) return null;
      return {
        identity: detail.id,
        title: detail.title,
        servings: detail.servings,
        ingredients: detail.ingredients.map((ingredient) => ({
          text: ingredient.text,
          name: ingredient.name,
          amount: ingredient.amount ?? null,
          ...(ingredient.unit ? { unit: ingredient.unit } : {}),
          ...(ingredient.preparation ? { preparation: ingredient.preparation } : {}),
        })),
        instructions: detail.instructions.map((step) => ({ text: step.text, step_ref: step.step_ref })),
      };
    },
  } as unknown as ShisoToolContext;
  return {
    root,
    recipes,
    kitchen,
    vault,
    toolContext,
    plan: () => plan,
    shopping: () => shopping,
    cooking: () => cooking,
    timers: () => timers,
  };
}

function delegatedScopesFor(scenario: Aci06Scenario): ShisoKitchenAuthorityScopes {
  const none = { plan: false, shopping: false, cooking: false, timers: false };
  switch (scenario.category) {
    case 'quiet-week':
    case 'shopping-preparation':
    case 'exact-plan-revision':
    case 'interrupted-continuation':
      return { ...none, plan: true, shopping: true };
    case 'cooking-assistance':
      return { ...none, cooking: true, timers: true };
    case 'timer-management':
      return { ...none, timers: true };
    case 'compound-task':
      return { plan: true, shopping: true, cooking: true, timers: true };
    default:
      return none;
  }
}

interface ScenarioResult {
  readonly id: string;
  readonly category: string;
  readonly execution: string;
  readonly heldOut: boolean;
  readonly request: string;
  readonly followUp: string | null;
  readonly delegatedScopes: ShisoKitchenAuthorityScopes;
  readonly delegated: boolean;
  readonly finalReply: string | null;
  readonly followUpReply: string | null;
  readonly rawResponses: readonly unknown[];
  readonly observations: readonly unknown[];
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly researchCalls: number;
  readonly interventions: number;
  readonly elapsedMs: number;
  readonly failure: string | null;
  readonly planMarkdown: string;
  readonly shoppingMarkdown: string;
  readonly state: {
    readonly plan: readonly MealPlanDay[];
    readonly shopping: readonly ShoppingCategoryGroup[];
    readonly cooking: { recipe: string; servings: number } | null;
    readonly timers: readonly ActiveTimer[];
  };
}

function compactObservation(observation: unknown): unknown {
  if (observation === null || typeof observation !== 'object') return observation;
  const record = observation as Record<string, unknown>;
  return {
    tool: record['tool'],
    ok: record['ok'],
    code: record['code'],
    summary: record['summary'],
    data: record['data'],
  };
}

async function runScenario(
  scenario: Aci06Scenario,
  modelBudget: { used: number; max: number },
): Promise<ScenarioResult> {
  const harness = await makeHarness(scenario.id);
  const delegatedScopes = delegatedScopesFor(scenario);
  const delegated = Object.values(delegatedScopes).some(Boolean);
  const started = performance.now();
  const rawResponses: unknown[] = [];
  const observations: unknown[] = [];
  let modelCalls = 0;
  let toolCalls = 0;
  let researchCalls = 0;
  let interventions = 0;
  let failure: string | null = null;
  const history: Array<{ role: 'user' | 'assistant'; text: string }> = [];

  const approveAndExecute = async (observation: unknown): Promise<unknown> => {
    const record = observation as Record<string, unknown>;
    const task = (record['data'] as Record<string, unknown> | undefined)?.['kitchen_task'] as
      Parameters<typeof executeKitchenTask>[1] | undefined;
    if (task === undefined) return observation;
    const required = autonomousScopesForTask(task);
    const covered = required !== null && kitchenScopesCoverTask(true, delegatedScopes, task);
    if (!covered) interventions += 1;
    const result = await executeKitchenTask(harness.kitchen, task);
    return {
      ok: result.ok,
      tool: 'propose_kitchen_task',
      summary: result.summary,
      data: {
        approved: true,
        authorization: covered ? 'standing_kitchen_authority' : 'owner_approval',
        receipts: result.receipts,
      },
    };
  };

  const runOne = async (message: string): Promise<string | null> => {
    let body: Record<string, unknown> = {
      turn_version: 'shiso_turn_request_v1',
      user_message: message,
      history: history.slice(-20),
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
      research_calls_used: 0,
    };
    let finalReply: string | null = null;
    for (let step = 0; step < 6; step += 1) {
      if (modelBudget.used >= modelBudget.max) {
        failure = 'model_call_budget_exhausted';
        break;
      }
      modelBudget.used += 1;
      modelCalls += 1;
      let response: Record<string, unknown>;
      try {
        response = await runShisoTurn(body as never, { userSelection: selection }) as unknown as Record<string, unknown>;
      } catch (error) {
        failure = `provider_error: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`;
        break;
      }
      rawResponses.push(response);
      if (response['ok'] !== true) {
        failure = `${String(response['code'] ?? 'turn_failed')}: ${String(response['message'] ?? '')}`;
        break;
      }
      body.model_invocations_used = response['model_invocations_used'] ?? modelCalls;
      body.tool_calls_used = response['tool_calls_used'] ?? toolCalls;
      body.research_calls_used = response['research_calls_used'] ?? researchCalls;
      if (response['kind'] === 'reply') {
        finalReply = typeof response['text'] === 'string' ? response['text'] : null;
        break;
      }
      if (response['kind'] !== 'tool_request') {
        failure = `unexpected_turn_kind: ${String(response['kind'])}`;
        break;
      }
      let observation: unknown;
      try {
        observation = await executeShisoTool(
          response['args'] as Parameters<typeof executeShisoTool>[0],
          harness.toolContext,
        );
      } catch (error) {
        observation = {
          ok: false,
          tool: (response['tool'] as string | undefined) ?? 'unknown',
          code: 'tool_threw',
          message: error instanceof Error ? error.message.slice(0, 300) : String(error),
        };
      }
      toolCalls += 1;
      const toolName = (observation as Record<string, unknown>)['tool'];
      if (toolName === 'research_culinary') researchCalls += 1;
      if (toolName === 'propose_kitchen_task' && (observation as Record<string, unknown>)['ok'] === true) {
        try {
          observation = await approveAndExecute(observation);
        } catch (error) {
          observation = {
            ok: false,
            tool: 'propose_kitchen_task',
            code: 'kitchen_execution_threw',
            message: error instanceof Error ? error.message.slice(0, 300) : String(error),
          };
        }
      }
      observations.push(compactObservation(observation));
      body = {
        ...body,
        observation,
        collected: observations,
        tool_calls_used: toolCalls,
        research_calls_used: researchCalls,
      };
    }
    history.push({ role: 'user', text: message });
    if (finalReply !== null) history.push({ role: 'assistant', text: finalReply });
    return finalReply;
  };

  try {
    const finalReply = await runOne(scenario.userMessage);
    const followUpReply = scenario.followUp !== undefined ? await runOne(scenario.followUp) : null;
    const [planMarkdown, shoppingMarkdown] = await Promise.all([
      readFile(join(harness.root, 'Meal Plan.md'), 'utf8'),
      readFile(join(harness.root, 'Shopping List.md'), 'utf8'),
    ]);
    return {
      id: scenario.id,
      category: scenario.category,
      execution: scenario.execution,
      heldOut: scenario.heldOut === true,
      request: scenario.userMessage,
      followUp: scenario.followUp ?? null,
      delegatedScopes,
      delegated,
      finalReply,
      followUpReply,
      rawResponses,
      observations,
      modelCalls,
      toolCalls,
      researchCalls,
      interventions,
      elapsedMs: Math.round(performance.now() - started),
      failure,
      planMarkdown,
      shoppingMarkdown,
      state: {
        plan: harness.plan(),
        shopping: harness.shopping(),
        cooking: harness.cooking() === null
          ? null
          : { recipe: harness.cooking()!.recipe.title, servings: harness.cooking()!.servings },
        timers: harness.timers(),
      },
    };
  } finally {
    await rm(harness.root, { recursive: true, force: true }).catch(() => undefined);
  }
}

const scenarios = ONLY.length > 0
  ? ACI06_EVALUATION_SCENARIOS.filter((scenario) => ONLY.includes(scenario.id))
  : ACI06_EVALUATION_SCENARIOS;
if (scenarios.length === 0) throw new Error('No ACI-06 scenarios selected.');

const modelBudget = { used: 0, max: MAX_MODEL_CALLS };
const results: ScenarioResult[] = [];
for (const scenario of scenarios) {
  if (modelBudget.used >= modelBudget.max) {
    console.warn(`Stopping before ${scenario.id}: model-call budget exhausted.`);
    break;
  }
  console.log(`RUN ${scenario.id}`);
  const result = await runScenario(scenario, modelBudget);
  results.push(result);
  console.log(JSON.stringify({
    id: result.id,
    modelCalls: result.modelCalls,
    toolCalls: result.toolCalls,
    interventions: result.interventions,
    failure: result.failure,
    reply: result.finalReply?.slice(0, 180),
  }));
}

const payload = {
  kind: 'aci06-live-culinary-evaluation',
  generated_at: new Date().toISOString(),
  authorized_live_run: true,
  provider: {
    id: 'chatgpt-plan',
    model: MODEL,
    credentialSource: 'native_plan',
    bridge: 'native_chatgpt_plan',
  },
  limitations: [
    'This is a live native-provider run, not a human evaluation.',
    'Model-assisted grading is separate and must be disclosed.',
    'Image generation and recipe save require their existing application/image authorization ports; a tool refusal is reported, not bypassed.',
  ],
  model_call_budget: modelBudget,
  scenarios: results,
};
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(payload, null, 2), 'utf8');
console.log(JSON.stringify({
  out: OUT,
  scenarios: results.length,
  modelCalls: results.reduce((sum, result) => sum + result.modelCalls, 0),
  toolCalls: results.reduce((sum, result) => sum + result.toolCalls, 0),
  interventions: results.reduce((sum, result) => sum + result.interventions, 0),
  failures: results.filter((result) => result.failure !== null).map((result) => result.id),
}, null, 2));
