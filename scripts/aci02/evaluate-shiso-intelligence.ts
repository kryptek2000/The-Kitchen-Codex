/**
 * ACI-02A — lightweight SHISO intelligence evaluation.
 *
 * Offline (default):
 *   bun x tsx scripts/aci02/evaluate-shiso-intelligence.ts --out /tmp/aci02.json
 *   Validates the 15–25 scenario set, category/held-out/compound coverage and
 *   compares the legacy, compact and craft prompt sizes.
 *
 * Live (separate owner authorization required):
 *   TKC_ACI02_LIVE_AUTHORIZED=1 bun x tsx scripts/aci02/evaluate-shiso-intelligence.ts \
 *     --live --limit 5 --out /tmp/aci02-live.json
 *
 * Live mode uses the server's existing provider registry and selected/configured
 * route. It never silently falls back to another provider and makes no image or
 * paid image-generation request. This is a one-turn baseline, not a substitute
 * for the real application acceptance workflow.
 */

import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import {
  SHISO_CORE_PROMPT,
  SHISO_CRAFT_CORE_PROMPT,
  SHISO_SYSTEM_PROMPT,
  buildShisoSystemPrompt,
  runShisoTurn,
  type ShisoPromptVariant,
} from '../../server/shiso/conversationTurn';
import { effectiveCapabilities, getRegisteredProviders } from '../../server/ai/providerRegistry';
import { resolveTextCandidateContext } from '../../server/ai/effectiveSelection';
import type { ShisoTurnRequestBody } from '../../src/core/shiso/protocol';
import {
  ACI02_EVALUATION_SCENARIOS,
  ACI02_SCENARIO_CATEGORIES,
  type Aci02EvaluationScenario,
} from './scenarios';

const ACI02_RUBRIC = [
  { dimension: 'Accuracy', weight: 0.25 },
  { dimension: 'Judgment and reasoning', weight: 0.20 },
  { dimension: 'Recipe coherence and practicality', weight: 0.15 },
  { dimension: 'Context understanding', weight: 0.10 },
  { dimension: 'Creativity and flavor composition', weight: 0.10 },
  { dimension: 'Teaching and sensory guidance', weight: 0.10 },
  { dimension: 'Personality and communication', weight: 0.05 },
  { dimension: 'Appropriate initiative', weight: 0.05 },
] as const;

type Args = {
  readonly live: boolean;
  readonly limit: number | null;
  readonly out: string | null;
  readonly variant: ShisoPromptVariant;
  readonly describeRoute: boolean;
};

function parseArgs(argv: readonly string[]): Args {
  let live = false;
  let limit: number | null = null;
  let out: string | null = null;
  let variant: ShisoPromptVariant = 'craft';
  let describeRoute = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--live') live = true;
    else if (arg === '--route') describeRoute = true;
    else if (arg === '--limit') {
      const value = Number(argv[index + 1]);
      if (Number.isInteger(value) && value > 0) limit = value;
      index += 1;
    } else if (arg === '--out') {
      out = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === '--variant') {
      const value = argv[index + 1];
      if (value === 'legacy' || value === 'compact' || value === 'craft') variant = value;
      index += 1;
    }
  }
  return { live, limit, out, variant, describeRoute };
}

function bodyFor(scenario: Aci02EvaluationScenario): ShisoTurnRequestBody {
  return {
    turn_version: 'shiso_turn_request_v1',
    user_message: scenario.userMessage,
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

/**
 * Builds one genuine conversational turn. Turn 1 is the scenario itself; turn 2
 * is the held follow-up with the first user/assistant pair in history. This is
 * prompt-level continuation, not a claim that application tools were executed.
 */
export function buildEvaluationTurn(
  scenario: Aci02EvaluationScenario,
  turnIndex: number,
  firstReplyText = '[This turn requested a capability or returned no prose.]',
): ShisoTurnRequestBody | null {
  if (turnIndex === 0) return bodyFor(scenario);
  if (turnIndex !== 1 || scenario.followUp === undefined || scenario.followUp.trim().length === 0) return null;
  return {
    ...bodyFor({ ...scenario, userMessage: scenario.followUp }),
    history: [
      { role: 'user', text: scenario.userMessage },
      { role: 'assistant', text: firstReplyText },
    ],
  };
}

function validateScenarios(): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const scenario of ACI02_EVALUATION_SCENARIOS) {
    if (ids.has(scenario.id)) problems.push(`duplicate scenario id: ${scenario.id}`);
    ids.add(scenario.id);
    if (!scenario.userMessage.trim()) problems.push(`empty message: ${scenario.id}`);
    if (scenario.expectedQualities.length === 0) problems.push(`no qualities: ${scenario.id}`);
  }
  if (ACI02_EVALUATION_SCENARIOS.length < 15 || ACI02_EVALUATION_SCENARIOS.length > 25) {
    problems.push(`scenario count ${ACI02_EVALUATION_SCENARIOS.length} is outside 15–25`);
  }
  for (const category of ACI02_SCENARIO_CATEGORIES) {
    if (!ACI02_EVALUATION_SCENARIOS.some((scenario) => scenario.category === category)) {
      problems.push(`missing category: ${category}`);
    }
  }
  if (!ACI02_EVALUATION_SCENARIOS.some((scenario) => scenario.heldOut === true)) {
    problems.push('missing held-out paraphrase');
  }
  if (!ACI02_EVALUATION_SCENARIOS.some((scenario) => scenario.compound === true)) {
    problems.push('missing compound scenario');
  }
  return problems;
}

function describeConfiguredRoute() {
  try {
    const registry = getRegisteredProviders();
    const context = resolveTextCandidateContext('shisoConversation', registry, undefined);
    return {
      credentialSource: context.credentialSource,
      candidates: context.candidates.map((candidate) => ({
        provider: candidate.provider.id,
        model: candidate.model,
        credentialSource: candidate.credentialSource,
        structuredOutput: effectiveCapabilities(
          registry.find((entry) => entry.provider.id === candidate.provider.id),
          candidate.model,
        ).structuredOutput,
      })),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message.slice(0, 300) : 'route resolution failed' };
  }
}

function promptMetrics() {
  const body = bodyFor(ACI02_EVALUATION_SCENARIOS[0]!);
  return {
    legacy: SHISO_SYSTEM_PROMPT.length,
    compact: SHISO_CORE_PROMPT.length,
    craft: SHISO_CRAFT_CORE_PROMPT.length,
    defaultCraft: buildShisoSystemPrompt(body).length,
    defaultIsCraft: buildShisoSystemPrompt(body) === SHISO_CRAFT_CORE_PROMPT,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const problems = validateScenarios();
  const metrics = promptMetrics();
  const scenarios = args.limit === null
    ? ACI02_EVALUATION_SCENARIOS
    : ACI02_EVALUATION_SCENARIOS.slice(0, args.limit);

  const report: Record<string, unknown> = {
    mode: args.live ? 'live' : 'offline',
    timestamp: new Date().toISOString(),
    scenarioCount: ACI02_EVALUATION_SCENARIOS.length,
    categories: ACI02_SCENARIO_CATEGORIES.map((category) => ({
      category,
      count: ACI02_EVALUATION_SCENARIOS.filter((scenario) => scenario.category === category).length,
    })),
    heldOut: ACI02_EVALUATION_SCENARIOS.filter((scenario) => scenario.heldOut === true).map((scenario) => scenario.id),
    compound: ACI02_EVALUATION_SCENARIOS.filter((scenario) => scenario.compound === true).map((scenario) => scenario.id),
    promptMetrics: metrics,
    promptVariant: args.variant,
    rubric: ACI02_RUBRIC,
    validationProblems: problems,
    ...(args.describeRoute ? { configuredRoute: describeConfiguredRoute() } : {}),
  };

  if (!args.live) {
    if (problems.length > 0) {
      console.error('ACI-02A offline validation failed:');
      for (const problem of problems) console.error(`- ${problem}`);
      process.exitCode = 1;
    } else {
      console.log(`ACI-02A offline baseline: ${scenarios.length} scenarios; coverage complete.`);
      console.log(`Prompt chars — legacy ${metrics.legacy}, compact ${metrics.compact}, craft ${metrics.craft}; default craft=${metrics.defaultIsCraft}.`);
    }
    if (args.out !== null) await writeFile(args.out, JSON.stringify(report, null, 2));
    return;
  }

  if (process.env['TKC_ACI02_LIVE_AUTHORIZED'] !== '1') {
    console.error('Live evaluation requires explicit owner authorization: set TKC_ACI02_LIVE_AUTHORIZED=1.');
    process.exitCode = 2;
    return;
  }

  const registry = getRegisteredProviders();
  const route = resolveTextCandidateContext('shisoConversation', registry, undefined);
  const selected = route.candidates[0];
  const routeReceipt = {
    provider: selected?.provider.id ?? null,
    model: selected?.model ?? null,
    credentialSource: route.credentialSource ?? selected?.credentialSource ?? null,
    promptVariant: args.variant,
  };
  const runOne = async (body: ShisoTurnRequestBody) => {
    const started = performance.now();
    let response: Awaited<ReturnType<typeof runShisoTurn>>;
    try {
      response = await runShisoTurn(body, {
        registry,
        userSelection: undefined,
        promptVariant: args.variant,
      });
    } catch (error) {
      response = {
        ok: false,
        code: 'internal_error',
        message: error instanceof Error ? error.message.slice(0, 300) : 'Evaluation call failed.',
        aiAttempted: true,
      } as never;
    }
    return {
      route: routeReceipt,
      latencyMs: Math.round(performance.now() - started),
      ok: response.ok,
      kind: response.ok ? response.kind : null,
      code: response.ok ? null : ('code' in response ? response.code : null),
      text: response.ok && response.kind === 'reply' ? response.text.slice(0, 2000) : null,
      tool: response.ok && response.kind === 'tool_request' ? response.tool : null,
    };
  };
  const results: Array<Record<string, unknown>> = [];
  for (const scenario of scenarios) {
    const firstBody = buildEvaluationTurn(scenario, 0);
    if (firstBody === null) continue;
    const first = await runOne(firstBody);
    const turns: Array<Record<string, unknown>> = [first];
    const firstText = first.kind === 'reply' && typeof first.text === 'string'
      ? first.text
      : '[This turn requested a capability or returned no prose.]';
    const followUpBody = buildEvaluationTurn(scenario, 1, firstText);
    if (followUpBody !== null) turns.push(await runOne(followUpBody));
    results.push({
      id: scenario.id,
      category: scenario.category,
      expectedQualities: scenario.expectedQualities,
      turns,
      // Human/blinded scoring placeholder; engineering shape only, not a claim.
      scores: null,
      notes: null,
    });
  }
  report['results'] = results;
  if (args.out !== null) await writeFile(args.out, JSON.stringify(report, null, 2));
  console.log(`ACI-02A live baseline: ${results.length} one-turn results recorded.`);
}

if (process.env['VITEST'] === undefined) void main();
