/**
 * ACI-05 live agentic-kitchen harness.
 *
 * Uses the REAL SHISO turn prompt/provider bridge, the REAL deterministic
 * kitchen capability, the REAL canonical Meal Plan / Shopping List serializers,
 * and a disposable on-disk Vault. The React UI is not mounted; the same
 * application capability layer and file owners are exercised.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import type { ShisoKitchenHost } from '../../src/application/shisoKitchen';

const endpoint = JSON.parse(readFileSync('/tmp/opencode/aci05-bridge-endpoint.json', 'utf8')) as {
  ok: boolean; url: string; token: string; accountKey: string;
};
if (!endpoint.ok) throw new Error('ChatGPT plan bridge unavailable');
process.env.TKC_DESKTOP_RUNTIME = '1';
process.env.TKC_CHATGPT_PLAN_BRIDGE_URL = endpoint.url;
process.env.TKC_CHATGPT_PLAN_BRIDGE_TOKEN = endpoint.token;

const { refreshChatGptPlanCatalog } = await import('../../server/ai/chatGptPlanBridge');
await refreshChatGptPlanCatalog({ maxAgeMs: 0 });
const { runShisoTurn } = await import('../../server/shiso/conversationTurn');
const { executeShisoTool } = await import('../../src/application/shisoTools');
const { createShisoKitchenCapability } = await import('../../src/application/shisoKitchen');
const { createShisoVaultCapability } = await import('../../src/application/shisoVaultCapabilities');
const { parseObsidianRecipeMarkdown, serializeMealPlanToMarkdown, serializeShoppingListToMarkdown } = await import('../../src/utils/markdownParser');
const { normalizeMealPlanDays } = await import('../../src/core/mealPlan');
const { createShisoTaskEvidenceStore, captureShisoTaskEvidence, renderShisoTaskEvidence } = await import('../../src/application/shisoTaskEvidence');
const { SHISO_LIMITS } = await import('../../src/core/shiso/protocol');


const MODEL = process.env.TKC_ACI05_MODEL || 'gpt-6-luna';
const selection = {
  kind: 'EXPLICIT_SELECTED',
  providerId: 'chatgpt-plan',
  modelId: MODEL,
  credentialSource: 'native_plan',
  accountKey: endpoint.accountKey,
} as const;

const RECIPE_FIXTURES = [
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
    file: 'Mushroom Risotto.md',
    markdown: `---
title: "Mushroom Risotto"
tags: [food/recipes]
category: Dinner
cuisine: Italian
servings: 4
---
# Mushroom Risotto
## Ingredients
- 2 cups arborio rice
- 1 lb mushrooms
- 1 onion
- 3 cloves garlic
- 1 cup parmesan
- 2 tbsp butter
- 6 cups chicken broth
## Instructions
1. Soften the onion and garlic, then add the rice and mushrooms.
2. Add the broth gradually and stir for 18 minutes.
3. Finish with butter and parmesan.
`,
  },
  {
    file: 'Black Bean Tacos.md',
    markdown: `---
title: "Black Bean Tacos"
tags: [food/recipes]
category: Dinner
cuisine: Mexican
servings: 4
---
# Black Bean Tacos
## Ingredients
- 2 cans black beans
- 8 tortillas
- 1 onion
- 2 limes
- 1 bunch cilantro
- 1 avocado
## Instructions
1. Warm the tortillas for 2 minutes.
2. Simmer the beans with onion and lime.
3. Finish with cilantro and avocado.
`,
  },
  {
    file: 'Pasta e Ceci.md',
    markdown: `---
title: "Pasta e Ceci"
tags: [food/recipes]
category: Dinner
cuisine: Italian
servings: 4
---
# Pasta e Ceci
## Ingredients
- 2 cups pasta
- 2 cans chickpeas
- 2 cans tomatoes
- 3 cloves garlic
- 1 tbsp rosemary
- 4 cups chicken broth
- 2 tbsp olive oil
## Instructions
1. Soften the garlic and rosemary in olive oil.
2. Add tomatoes, chickpeas and broth; simmer for 12 minutes.
3. Cook the pasta in the sauce until tender.
`,
  },
];

interface HarnessState {
  readonly root: string;
  recipes: import('../../src/types').ObsidianRecipe[];
  mealPlan: import('../../src/types').MealPlanDay[];
  shopping: import('../../src/types').ShoppingCategoryGroup[];
  cooking: { recipe: import('../../src/types').ObsidianRecipe; servings: number } | null;
  timers: import('../../src/types').ActiveTimer[];
  kitchen: ReturnType<typeof createShisoKitchenCapability>;
  vault: ReturnType<typeof createShisoVaultCapability>;
  toolContext: ShisoToolContext;
}

async function makeHarness(label: string, withExistingEntries: boolean): Promise<HarnessState> {
  const root = await mkdtemp(`/tmp/tkc-aci05-${label}-`);
  await mkdir(join(root, 'Recipes', 'Dinner'), { recursive: true });
  const recipes = [];
  for (const fixture of RECIPE_FIXTURES) {
    const filePath = join(root, 'Recipes', 'Dinner', fixture.file);
    await writeFile(filePath, fixture.markdown, 'utf8');
    recipes.push(parseObsidianRecipeMarkdown(fixture.markdown, fixture.file, `Recipes/Dinner/${fixture.file}`));
  }
  let mealPlan = normalizeMealPlanDays(withExistingEntries
    ? [{ dayName: 'Monday', lunch: { recipeTitle: 'Leftover Lunch' } }]
    : []);
  let shopping = withExistingEntries
    ? [{ category: 'Custom', items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: false }, { id: 'soap', text: 'dish soap', recipeSources: ['Custom'], isChecked: false }] }]
    : [];
  let cooking: HarnessState['cooking'] = null;
  let timers: HarnessState['timers'] = [];
  await writeFile(join(root, 'Meal Plan.md'), serializeMealPlanToMarkdown(mealPlan), 'utf8');
  await writeFile(join(root, 'Shopping List.md'), serializeShoppingListToMarkdown(shopping), 'utf8');

  const host: ShisoKitchenHost = {
    getRecipes: () => recipes,
    getMealPlan: () => mealPlan,
    getShopping: () => shopping,
    getCookingRecipe: () => cooking,
    getTimers: () => timers,
    now: () => Date.now(),
    getVaultState: () => ({ connected: true, writable: true }),
    setMealPlan: (next) => { mealPlan = next; },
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
    getIdentity: () => ({ id: 'aci05-live-vault', source: 'personal' }),
    onSelectRecipe: (recipe) => { selectedId = recipe.id; },
  });
  const toolContext = {
    vault,
    kitchen,
    session: null,
    nutrition: null,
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
    get mealPlan() { return mealPlan; },
    get shopping() { return shopping; },
    get cooking() { return cooking; },
    get timers() { return timers; },
    kitchen,
    vault,
    toolContext,
  };
}

async function runConversation(state: HarnessState, question: string, maxSteps = 8) {
  const started = Date.now();
  let body = {
    turn_version: 'shiso_turn_request_v1',
    user_message: question,
    history: [] as Array<{ role: 'user' | 'assistant'; text: string }>,
    context: { recipe: null, nutrition: { available: false }, recipeKey: null, sessionIdentity: null },
    model_invocations_used: 0,
    tool_calls_used: 0,
  } as Record<string, unknown>;
  const collected: Array<{ tool: string; ok: boolean; summary: string }> = [];
  const transcript: Array<Record<string, unknown>> = [];
  const cache = new Map<string, import('../../src/core/shiso/protocol').ShisoObservation>();
  const taskEvidence = createShisoTaskEvidenceStore();
  const stateChanging = new Set(['update_meal_plan', 'prepare_shopping_list', 'start_cooking_mode', 'manage_timer']);
  for (let step = 0; step < maxSteps; step += 1) {
    const modelUsed = typeof body.model_invocations_used === 'number' ? body.model_invocations_used : 0;
    const toolUsed = typeof body.tool_calls_used === 'number' ? body.tool_calls_used : 0;
    if (modelUsed >= SHISO_LIMITS.maxModelInvocationsPerTurn - 1 || toolUsed >= SHISO_LIMITS.maxToolCallsPerTurn) {
      body = { ...body, finalize: true };
    }
    const response = await runShisoTurn(body as never, { userSelection: selection });
    transcript.push({ step, response });
    if (response.ok !== true) {
      return { ok: false, failure: response, transcript, collected, elapsedMs: Date.now() - started, modelCalls: transcript.length, toolCalls: collected.length };
    }
    body.model_invocations_used = response.model_invocations_used;
    body.tool_calls_used = response.tool_calls_used;
    if (response.kind === 'reply') {
      return { ok: true, reply: response.text, transcript, collected, elapsedMs: Date.now() - started, modelCalls: transcript.length, toolCalls: collected.length };
    }
    const signature = `${response.tool}:${JSON.stringify(response.args)}`;
    const cached = cache.get(signature);
    const observation = cached ?? await executeShisoTool(response.args, state.toolContext);
    if (cached === undefined) {
      cache.set(signature, observation);
      collected.push({
        tool: observation.tool,
        ok: observation.ok,
        summary: observation.ok ? observation.summary : (observation as { message: string }).message,
      });
      if (observation.ok && stateChanging.has(observation.tool)) cache.clear();
      captureShisoTaskEvidence(taskEvidence, observation);
    }
    body = {
      ...body,
      observation,
      collected,
      ...(renderShisoTaskEvidence(taskEvidence).length > 0
        ? { task_evidence: renderShisoTaskEvidence(taskEvidence) }
        : {}),
      tool_calls_used: cached === undefined ? response.tool_calls_used + 1 : response.tool_calls_used,
    };
  }
  return { ok: false, failure: 'step_limit', transcript, collected, elapsedMs: Date.now() - started, modelCalls: transcript.length, toolCalls: collected.length };
}

const results: Record<string, unknown> = { model: MODEL, candidates: [] };
const quiet = await makeHarness('quiet-week', true);
const quietRun = await runConversation(quiet, 'Plan five excellent dinners for this week for two people. Use my saved recipes where appropriate, keep the meals varied, make smart use of overlapping ingredients, and prepare my shopping list.');
const quietPlan = await readFile(join(quiet.root, 'Meal Plan.md'), 'utf8');
const quietShopping = await readFile(join(quiet.root, 'Shopping List.md'), 'utf8');
(results['candidates'] as unknown[]).push({
  id: 'quiet-week',
  run: quietRun,
  planMarkdown: quietPlan,
  shoppingMarkdown: quietShopping,
  state: {
    mealPlan: quiet.mealPlan,
    shopping: quiet.shopping,
    timers: quiet.timers,
  },
});

const revisionRun = await runConversation(quiet, 'Swap Thursday dinner to Tomato Orzo Soup and keep the rest of the plan unchanged. Refresh the shopping list if it needs it.');
const quietPlanAfterRevision = await readFile(join(quiet.root, 'Meal Plan.md'), 'utf8');
const quietShoppingAfterRevision = await readFile(join(quiet.root, 'Shopping List.md'), 'utf8');
(results['candidates'] as unknown[]).push({
  id: 'quiet-week-revision',
  run: revisionRun,
  planMarkdown: quietPlanAfterRevision,
  shoppingMarkdown: quietShoppingAfterRevision,
  state: {
    mealPlan: quiet.mealPlan,
    shopping: quiet.shopping,
    timers: quiet.timers,
  },
});

const chef = await makeHarness('chefs-counter', false);
const selected = chef.recipes.find((recipe) => recipe.title === 'Lemon Herb Chicken');
if (!selected) throw new Error('chef fixture missing');
chef.vault.selectRecipe(selected.id);
const chefRun = await runConversation(chef, 'Help me cook the Lemon Herb Chicken dinner so everything is ready at approximately the same time. Open the existing Cooking Mode and tell me the practical sequence. Do not start the roast timer until I tell you the pan is in the oven.');
(results['candidates'] as unknown[]).push({
  id: 'chefs-counter',
  run: chefRun,
  state: {
    cooking: chef.cooking ? { recipe_id: chef.cooking.recipe.id, title: chef.cooking.recipe.title, servings: chef.cooking.servings } : null,
    timers: chef.timers,
  },
});
const chefTimerRun = await runConversation(chef, 'The chicken and potatoes are on the sheet pan and in the oven now. Start the 25-minute roast timer and confirm the actual timer receipt.');
(results['candidates'] as unknown[]).push({
  id: 'chefs-counter-timer',
  run: chefTimerRun,
  state: {
    cooking: chef.cooking ? { recipe_id: chef.cooking.recipe.id, title: chef.cooking.recipe.title, servings: chef.cooking.servings } : null,
    timers: chef.timers,
  },
});

await writeFile('/tmp/opencode/aci05-live-agentic.json', JSON.stringify(results, null, 2));
console.log(JSON.stringify({
  out: '/tmp/opencode/aci05-live-agentic.json',
  quiet: { ok: (quietRun as { ok: boolean }).ok, tools: (quietRun as { collected?: unknown[] }).collected?.length, reply: String((quietRun as { reply?: string }).reply ?? '').slice(0, 240) },
  chef: { ok: (chefRun as { ok: boolean }).ok, tools: (chefRun as { collected?: unknown[] }).collected?.length, cooking: chef.cooking, timers: chef.timers.length, reply: String((chefRun as { reply?: string }).reply ?? '').slice(0, 240) },
}, null, 2));
