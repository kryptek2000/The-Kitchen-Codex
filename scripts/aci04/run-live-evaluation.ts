/**
 * ACI-04 live evaluation runner.
 *
 * Uses the REAL native ChatGPT plan research route, the REAL SHISO turn prompt,
 * the REAL browser tool executor and the REAL server research operation. It
 * never mocks search results. The only mocked cases are the separate security
 * fixtures in the Vitest suites.
 *
 * Controlled budget: model calls are counted; the runner stops before exceeding
 * TKC_ACI04_MAX_MODEL_CALLS (default 24). Each scenario also has a hard turn
 * loop bound.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { ACI04_EVALUATION_SCENARIOS } from './scenarios';

const endpoint = JSON.parse(readFileSync('/tmp/opencode/aci04-bridge-endpoint.json', 'utf8')) as {
  ok: boolean;
  url: string;
  token: string;
  accountKey: string;
};
if (!endpoint.ok) throw new Error('ChatGPT plan bridge is unavailable');
process.env.TKC_DESKTOP_RUNTIME = '1';
process.env.TKC_CHATGPT_PLAN_BRIDGE_URL = endpoint.url;
process.env.TKC_CHATGPT_PLAN_BRIDGE_TOKEN = endpoint.token;

const MODEL = process.env.TKC_ACI04_MODEL || 'gpt-6-luna';
const MAX_MODEL_CALLS = Number(process.env.TKC_ACI04_MAX_MODEL_CALLS || 24);
const OUT = process.env.TKC_ACI04_LIVE_OUT || '/tmp/opencode/aci04-live-evaluation.json';
const ONLY = (process.env.TKC_ACI04_ONLY || '').split(',').map((value) => value.trim()).filter(Boolean);

const { refreshChatGptPlanCatalog } = await import('../../server/ai/chatGptPlanBridge');
await refreshChatGptPlanCatalog({ maxAgeMs: 0 });
const { runShisoTurn } = await import('../../server/shiso/conversationTurn');
const { researchCulinaryOnServer, CULINARY_RESEARCH_VERSION } = await import('../../server/culinaryResearch');
const { executeShisoTool } = await import('../../src/application/shisoTools');

const selection = {
  kind: 'EXPLICIT_SELECTED',
  providerId: 'chatgpt-plan',
  modelId: MODEL,
  credentialSource: 'native_plan',
  accountKey: endpoint.accountKey,
} as const;

const emptyNutrition = {
  available: false,
  summary: null,
  unresolvedCount: 0,
  needsAmountCount: 0,
  needsMatchCount: 0,
  unsavedWorkingReview: false,
};
const context = {
  recipe: null,
  nutrition: emptyNutrition,
  recipeKey: null,
  sessionIdentity: null,
};

let modelCalls = 0;
let researchCalls = 0;

const toolContext = {
  session: null,
  recipe: null,
  nutrition: null,
  researchCulinary: async ({ question, aspects, context: researchContext, signal }: {
    question: string;
    aspects?: readonly string[];
    context?: string;
    signal?: AbortSignal;
  }) => {
    researchCalls += 1;
    const result = await researchCulinaryOnServer(
      {
        request_version: CULINARY_RESEARCH_VERSION,
        question,
        ...(aspects !== undefined ? { aspects } : {}),
        ...(researchContext !== undefined ? { context: researchContext } : {}),
      },
      selection,
      signal,
    );
    if (result.ok) return { ok: true as const, ...result };
    const failed = result as { code: string; message: string };
    return { ok: false as const, code: failed.code, message: failed.message, question };
  },
} as never;

async function runScenario(scenario: (typeof ACI04_EVALUATION_SCENARIOS)[number]) {
  if (modelCalls >= MAX_MODEL_CALLS) {
    return { skipped: true, reason: 'model_call_budget_exhausted' };
  }
  const started = Date.now();
  let body = {
    turn_version: 'shiso_turn_request_v1',
    user_message: scenario.userMessage,
    history: [] as Array<{ role: 'user' | 'assistant'; text: string }>,
    context,
    model_invocations_used: 0,
    tool_calls_used: 0,
  } as Record<string, unknown>;
  const collected: Array<{ tool: string; ok: boolean; summary: string }> = [];
  const transcript: Array<Record<string, unknown>> = [];
  let researchObservation: Record<string, unknown> | null = null;
  let finalReply: string | null = null;
  let failure: string | null = null;

  for (let step = 0; step < 6; step += 1) {
    if (modelCalls >= MAX_MODEL_CALLS) {
      failure = 'model_call_budget_exhausted';
      break;
    }
    modelCalls += 1;
    const response = await runShisoTurn(body as never, { userSelection: selection });
    transcript.push({ step, response });
    if (response.ok !== true) {
      failure = `${(response as { code?: string }).code ?? 'turn_failed'}: ${(response as { message?: string }).message ?? ''}`;
      break;
    }
    body.model_invocations_used = response.model_invocations_used;
    body.tool_calls_used = response.tool_calls_used;
    if (response.kind === 'reply') {
      finalReply = response.text;
      break;
    }
    const observation = await executeShisoTool(response.args, toolContext);
    if (observation.ok) {
      collected.push({ tool: observation.tool, ok: true, summary: observation.summary });
      if (observation.tool === 'research_culinary') researchObservation = observation as unknown as Record<string, unknown>;
    } else {
      const failed = observation as { code: string; message: string };
      collected.push({ tool: observation.tool, ok: false, summary: `${failed.code}: ${failed.message}` });
    }
    body = {
      ...body,
      observation,
      collected,
      tool_calls_used: (body.tool_calls_used as number) + 1,
    };
  }

  const researchData = researchObservation?.['data'] as Record<string, unknown> | undefined;
  return {
    id: scenario.id,
    category: scenario.category,
    safetyCritical: scenario.safetyCritical === true,
    heldOut: scenario.heldOut === true,
    question: scenario.userMessage,
    researchUsed: collected.some((entry) => entry.tool === 'research_culinary'),
    tools: collected,
    modelCalls: transcript.length,
    researchCallsAtEnd: researchCalls,
    latencyMs: Date.now() - started,
    finalReply,
    failure,
    research: researchData
      ? {
          findings: researchData['findings'],
          sources: researchData['sources'],
          guardian: researchData['guardian'],
          limitations: researchData['limitations'],
          unresolvedAspects: researchData['unresolved_aspects'],
          conflicts: researchData['conflicts'],
          partial: researchData['partial'],
          route: researchData['research_route'],
        }
      : null,
    transcript,
  };
}

const results = [];
for (const scenario of ACI04_EVALUATION_SCENARIOS) {
  if (ONLY.length > 0 && !ONLY.includes(scenario.id)) continue;
  const result = await runScenario(scenario);
  results.push(result);
  console.log(JSON.stringify({
    id: scenario.id,
    researchUsed: (result as { researchUsed?: boolean }).researchUsed,
    findings: (result as { research?: { findings?: unknown[] } }).research?.findings?.length,
    guardian: (result as { research?: { guardian?: { outcome?: string } } }).research?.guardian?.outcome,
    failure: (result as { failure?: string | null }).failure,
    modelCalls: (result as { modelCalls?: number }).modelCalls,
  }));
}

writeFileSync(OUT, JSON.stringify({
  model: MODEL,
  modelCalls,
  researchCalls,
  scenarios: results,
}, null, 2));
console.log(JSON.stringify({ out: OUT, modelCalls, researchCalls, scenarios: results.length }));
