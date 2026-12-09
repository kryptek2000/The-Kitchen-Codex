/**
 * Build reproducible ACI-03 live prompts for the three compared cores:
 * the accepted ACI-02 Craft baseline, the ACI-03 Craft core, and Compact.
 *
 * The baseline core is extracted from the accepted merged commit so the
 * comparison is not quietly rewritten by the new candidate.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildShisoSystemPrompt, buildUserBlock } from '../../server/shiso/conversationTurn';
import { SHISO_DECISION_SCHEMA } from '../../src/core/shiso/protocol';
import type { ShisoTurnRequestBody } from '../../src/core/shiso/protocol';
import { ACI03_EVALUATION_SCENARIOS } from './scenarios';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const BASELINE = 'e7b2711acae3b0794eea959b9bee25ac3e5c2993';
const OUT = process.env.TKC_ACI03_PROMPTS_OUT || '/tmp/opencode/aci03-live-prompts.json';

function baselineCraftCore(): string {
  const source = execFileSync('git', ['show', `${BASELINE}:server/shiso/conversationTurn.ts`], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  const marker = 'export const SHISO_CRAFT_CORE_PROMPT = [';
  const start = source.indexOf(marker);
  if (start < 0) throw new Error('baseline Craft core not found');
  const bodyStart = start + marker.length;
  const end = source.indexOf("].join('\\n');", bodyStart);
  if (end < 0) throw new Error('baseline Craft core terminator not found');
  const body = source.slice(bodyStart, end);
  const entries = new Function(`return [${body}];`)() as unknown;
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== 'string')) {
    throw new Error('baseline Craft core is not a string array');
  }
  return (entries as string[]).join('\n');
}

const emptyNutrition = {
  available: false,
  summary: null,
  unresolvedCount: 0,
  needsAmountCount: 0,
  needsMatchCount: 0,
  unsavedWorkingReview: false,
};

function bodyFor(userMessage: string): ShisoTurnRequestBody {
  return {
    turn_version: 'shiso_turn_request_v1',
    user_message: userMessage,
    history: [],
    context: {
      recipe: null,
      nutrition: emptyNutrition,
      recipeKey: null,
      sessionIdentity: null,
    },
    model_invocations_used: 0,
    tool_calls_used: 0,
  } as ShisoTurnRequestBody;
}

const adapter = `\n\nReturn exactly one JSON object and no Markdown or prose. It must match this schema; the application will reject anything else:\n${JSON.stringify(SHISO_DECISION_SCHEMA)}`;
const baseline = baselineCraftCore();

const cases = ACI03_EVALUATION_SCENARIOS.map((scenario) => {
  const body = bodyFor(scenario.userMessage);
  const userBlock = buildUserBlock(body);
  return {
    id: scenario.id,
    category: scenario.category,
    prompt: scenario.userMessage,
    expectedQualities: scenario.expectedQualities,
    heldOut: scenario.heldOut === true,
    prompts: {
      'craft-baseline': `${baseline}\n\n${userBlock}${adapter}`,
      craft: `${buildShisoSystemPrompt(body, 'craft')}\n\n${userBlock}${adapter}`,
      compact: `${buildShisoSystemPrompt(body, 'compact')}\n\n${userBlock}${adapter}`,
    },
  };
});

const payload = {
  baselineCommit: BASELINE,
  baselineCraftChars: baseline.length,
  cases,
};
writeFileSync(OUT, JSON.stringify(payload, null, 2));
console.log(JSON.stringify({
  output: OUT,
  cases: cases.length,
  baselineCraftChars: baseline.length,
  promptChars: Object.fromEntries(['craft-baseline', 'craft', 'compact'].map((variant) => [
    variant,
    cases[0]?.prompts[variant as keyof (typeof cases)[number]['prompts']].length ?? 0,
  ])),
}));
