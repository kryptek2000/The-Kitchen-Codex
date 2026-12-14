# ASA-03 / F1 — Model Intelligence and Context Engineering

This document records the ASA-03 request-representation work, the F1 correction
and the synthetic evaluation suite. It is engineering evidence, not a claim of
live-model acceptance. No paid model call was made during implementation.

## 1. What changed

- The always-on SHISO core keeps culinary identity, judgment, authority
  separation, editing/persistence rules and communication discipline.
- Duplicated operational sections (`CAPABILITY INDEX`, `KITCHEN COORDINATION`,
  `INVESTIGATION AND EVIDENCE`) are omitted from composed production prompts.
  Compact contracts remain available; domain instructions load only after
  application evidence from that domain.
- An always-on `OBJECTIVE COMPLETION` policy makes explicit quantities
  completion contracts, treats the current observation and collected evidence
  as the application ledger, and permits materially different follow-up
  discovery. It contains no recipe-, ingredient- or cuisine-specific rule.
- The nutrition module does not load merely because a review is open. It loads
  after a nutrition capability observation, including capability status.
- The kitchen module loads after kitchen evidence, including a standalone
  `propose_kitchen_task` observation. Vault and research modules remain
  evidence-triggered, never keyword routed.
- `buildShisoPromptParts` exposes one logical request with explicit trust
  boundaries: trusted `instructions`, native user/assistant `messages`, the
  current `userBlock`, and a flattened compatibility `prompt`.
- `AiProvider.generateConversation` is optional. The ChatGPT plan adapter uses
  the native instruction channel and native history. Other adapters keep the
  flattened compatibility representation and the full structured schema.
- Plain-text native requests use a 285-character decision contract instead of
  appending the 5,319-character JSON schema. The server parser and tool
  validators remain authoritative.
- Native history is bounded by the existing `maxContextChars` turn-data budget
  and a 1,200-character per-message cap. No new spending or execution limit was
  introduced.

### F1 correction

The native desktop ChatGPT service enforces a 20,000-character instruction
limit. ASA-03 exceeded it for ordinary nutrition, kitchen, combined and
long-history requests. F1 compacts the composed instruction field, validates it
against the actual desktop validator, and adds a pre-dispatch guard that
refuses an unexpected overflow rather than sending a request the desktop would
reject.

The collected-findings guidance previously said “do not request the same
capability again”. That contradicted legitimate distinct retrievals. F1 now
distinguishes an identical call with identical arguments from a new call with a
different `recipe_id`, a materially different query, or a fresh read after
state changes. The same correction is present in the supported legacy path; the
legitimate final-decision restriction remains.

## 2. Native instruction boundary

Measured with the same fixtures and noon UTC clock. The actual desktop
`validateRequest` accepted every F1 row. The exhaustive worst case covered all
16 fixed-domain module combinations under full, split and empty availability:
**19,579 characters**, leaving **421 characters** below the existing 20,000
limit.

| Case | ASA-03 instructions | ASA-03 validator | F1 instructions | F1 validator |
|---|---:|---|---:|---|
| Greeting | 15,065 | accepted | 12,872 | accepted |
| Nutrition review open | 15,065 | accepted | 12,872 | accepted |
| Nutrition observation | 20,167 | rejected | 15,222 | accepted |
| Capability status | 20,167 | rejected | 15,222 | accepted |
| Kitchen, no availability | 20,459 | rejected | 14,612 | accepted |
| Kitchen with availability | 21,035 | rejected | 15,207 | accepted |
| Nutrition + Vault evidence | 21,623 | rejected | 16,096 | accepted |
| Research observation | 18,079 | accepted | 13,949 | accepted |
| Vault retrieval | 16,521 | accepted | 13,746 | accepted |
| All four domains collected | 30,607 | rejected | 19,508 | accepted |
| Standalone kitchen proposal | 15,065 | accepted | 15,207 | accepted |
| Long history + all domains | 30,607 | rejected | 19,508 | accepted |

The long-history native input carried 11,650 characters of bounded message
content and remained within the separate message and aggregate input limits.
The F1 all-domains provider JSON was 20,430 UTF-8 bytes; the instruction field
itself remained below 20,000. The flat prompt for that fixture is larger
(19,873 characters) because it includes the full structured schema for
compatibility providers; the desktop instruction ceiling applies only to the
native instruction channel.

## 3. Synthetic evaluation A–K

`tests/unit/asa03ModelIntelligence.test.ts` is the reusable intelligence suite.
`tests/unit/asa03NativeTransportBoundary.test.ts` is the F1 transport suite.

| Case | Contract exercised |
|---|---|
| A | Greeting stays compact; no nutrition or kitchen module. |
| B | An open nutrition review alone does not inject the module. |
| C | Nutrition/kitchen detail loads after the matching observation. |
| D | Quantified objective policy is present, general, and free of the old anti-adaptation instruction. |
| E | Instructions, history and current user content stay separate. |
| F | Untrusted tool text remains outside trusted instructions. |
| G | ChatGPT plan receives native instructions and history; no full schema dump. |
| H | A narrow search can recover through the complete Vault index, read all three candidates, and finish within the existing budget. Decision five is inspected before the third read; all three provenance IDs, distinct techniques and the exact objective reach the final decision. |
| I | A greeting does not start a tool workflow. |
| J | Long history is bounded and the current request remains last. |
| K | Native instruction composition, provider/bridge serialization and the actual desktop validator accept every fixed-domain combination. |

These are deterministic orchestration and serialization tests. Case H uses a
scripted provider; it proves the application permits the recovery path, not that
a particular live model will choose it. Live culinary quality, latency and
provider behavior remain owner-acceptance evidence.

## 4. Benchmark diagnosis

The owner benchmark retrieved two recipes and then asked for the third. The
Vault search itself is not capped at two and does not silently discard results;
it performs bounded literal matching over title, ingredient, category/cuisine
and metadata. The deterministic prompt review found three contributing causes:

1. The core told the model to search at most once per requested role and to
   `STOP DISCOVERING`, discouraging a materially different follow-up query.
2. No general completion contract told the model that a quantified request is
   incomplete until the verified count is met, or that a partial search result
   is not collection coverage.
3. The full request was flattened into one user message, mixing trusted
   instructions, history and application evidence. The native plan adapter had
   no instruction/history separation.

The candidate removes the conflicting instructions, adds the general completion
policy, exposes the complete Vault index as an adaptation path, separates trusted
instructions from native history and removes the collected-findings warning
against legitimate distinct retrievals. It does not special-case chicken,
fabricate recipe content, change search semantics or raise budgets. The
deterministic partial-recovery path retains verified findings when the objective
cannot be completed.

## 5. Verification

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/vitest run tests/unit/asa03ModelIntelligence.test.ts
./node_modules/.bin/vitest run tests/unit/asa03NativeTransportBoundary.test.ts
./node_modules/.bin/vitest run tests/unit/shisoMultiRecipeCompletion.test.ts
./node_modules/.bin/vitest run tests/unit/chatGptPlanRouting.test.ts tests/unit/asa02ProviderReadiness.test.ts
./node_modules/.bin/vitest run tests/security/shisoConversation.test.ts
npm run build
```

The F1 closure report records the exact commands, results and frozen candidate
hashes.
