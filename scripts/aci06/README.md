# ACI-06 live evaluation harness

This directory contains the ACI-06 operational evaluation, the 20-scenario
culinary plan, and the gated live native-provider harness.

## 1. What is already runnable without a provider

```bash
bun x tsx scripts/aci06/run-deterministic-evaluation.ts
bun run test tests/unit/aci06Scenarios.test.ts
```

The deterministic runner exercises the real SHISO conversation loop and real
kitchen capability with an in-memory kitchen and a deterministic provider
fixture. It proves authorization, receipts, compound execution, timers,
continuity and scope coverage. It is **not** a live culinary score.

## 2. Prerequisites for the live session

1. The native desktop app is running and exposes its ChatGPT subscription plan
   bridge.
2. The bridge writes an endpoint file with this shape:

```json
{
  "ok": true,
  "url": "http://127.0.0.1:PORT/...",
  "token": "…",
  "accountKey": "…"
}
```

Default path: `/tmp/opencode/aci06-bridge-endpoint.json`.
Override with `TKC_ACI06_BRIDGE_ENDPOINT_FILE`.

3. The Product Owner/architect has separately authorized the live session.
   Set:

```bash
export TKC_ACI06_LIVE_AUTHORIZED=1
```

The harness refuses to run without this explicit gate. It uses only the
`chatgpt-plan` / `native_plan` route. It never falls back to Gemini,
OpenRouter, OpenAI or another paid provider.

## 3. Run the live evaluation

```bash
TKC_ACI06_LIVE_AUTHORIZED=1 \
TKC_ACI06_BRIDGE_ENDPOINT_FILE=/tmp/opencode/aci06-bridge-endpoint.json \
TKC_ACI06_MODEL=gpt-6-luna \
TKC_ACI06_MAX_MODEL_CALLS=80 \
bun x tsx scripts/aci06/run-live-evaluation.ts
```

Optional selection:

```bash
TKC_ACI06_ONLY=aci06-quiet-week,aci06-cooking-assistance \
bun x tsx scripts/aci06/run-live-evaluation.ts
```

Output: `/tmp/opencode/aci06-live-evaluation.json` (override with
`TKC_ACI06_LIVE_OUT`).

Each scenario records:

- raw model responses
- actual tool observations
- actual execution receipts
- delegated scopes and intervention count
- model/tool/research call counts
- elapsed time
- disposable Vault Meal Plan and Shopping List files
- final Cooking Mode/timer state
- failures and refusals

## 4. Grade the live evidence (model-assisted)

```bash
TKC_ACI06_LIVE_AUTHORIZED=1 \
bun x tsx scripts/aci06/grade-live-evaluation.ts
```

Output: `/tmp/opencode/aci06-live-grader.json`.

The grader is an independent **model-assisted** review of the collected
evidence. It is not human evaluation. It receives the actual receipts and
persisted files, and hard-gate failures are reported independently of the
weighted prose score.

## 5. Scenario coverage

`scripts/aci06/scenarios.ts` contains one scenario for each required area:

1. Professional recipe development
2. Complex culinary troubleshooting
3. Food science and technique
4. Creative flavor composition
5. Ingredient substitution
6. Dietary adaptation (held out)
7. Unfamiliar ingredient research
8. Advanced nutrition
9. Recipe refinement (held out)
10. Recipe image workflow
11. Authorized canonical recipe save
12. Contextual follow-up and correction
13. Interrupted task continuation
14. Local preference handling (held out)
15. Quiet Week meal planning
16. Shopping preparation
17. Exact meal-plan revision (held out)
18. Cooking assistance
19. Timer management
20. Compound culinary task

Kitchen scenarios are pre-granted the relevant test scopes so the run can
demonstrate delegated execution with zero repeated approvals. The grant is a
test-session setup, not a user permission claim; the report must say so.

## 6. Honest limitations

- The live harness cannot manufacture image-provider authorization, canonical
  Save authorization or a nutrition bundle. If a scenario calls those tools
  without their real application ports, the tool returns a refusal and the
  result is recorded. The harness never bypasses the authority.
- The grader is model-assisted, not human assessment.
- A missing live bridge means the live session did not happen. Do not report
  live scores from the deterministic runner.
- No owner Vault is used. Every live run gets a disposable temporary Vault and
  deletes it after reading its final files into the result record.
