# ASA-03 — Model Intelligence and Context Engineering

This document records the ASA-03 request-representation work and the synthetic
evaluation suite. It is engineering evidence, not a claim of live-model
acceptance. No paid model call was made during implementation.

## 1. What changed

- The always-on SHISO core keeps culinary identity, judgment, authority
  separation, editing/persistence rules and communication discipline.
- Duplicated operational sections (`CAPABILITY INDEX`, `KITCHEN COORDINATION`,
  `INVESTIGATION AND EVIDENCE`) are no longer concatenated into the core.
  Their compact contracts remain available; full domain instructions load only
  after application evidence from that domain.
- An always-on `OBJECTIVE COMPLETION` policy makes explicit quantities
  completion contracts, treats the current observation and collected evidence
  as the application ledger, and permits materially different follow-up
  discovery. It contains no recipe-, ingredient- or cuisine-specific rule.
- The nutrition module no longer loads merely because a review is open. It
  loads after a nutrition capability observation, including capability status.
- The kitchen/vault/research modules remain evidence-triggered, never keyword
  routed.
- `buildShisoPromptParts` now exposes one logical request with explicit trust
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

## 2. Request measurements

Character counts from the recorded baseline (`c236e594…`) and the ASA-03
candidate. The baseline and candidate use the same fixture texts.

| Case | Baseline system | Baseline prompt | Candidate system | Candidate flat prompt | Candidate native request |
|---|---:|---:|---:|---:|---:|
| Greeting | 17,645 | 18,571 | 13,409 | 14,335 | 14,618 |
| Three-recipe objective | 17,645 | 18,698 | 13,409 | 14,462 | 14,745 |
| Nutrition review open | 24,792 | 25,807 | 13,409 | 14,424 | 14,707 |
| Nutrition observation | — | — | 18,511 | 19,569 | 19,852 |
| Kitchen observation | — | — | 19,379 | 20,434 | 20,717 |
| 24-message history | — | 30,386 | 13,409 | 26,150 | 26,137 |

The candidate native request count is `instructions + decision contract +
message content`. It excludes the full structured schema and provider envelope.
The greeting system prompt is 24.0% smaller; the greeting flat prompt is 22.8%
smaller. Like-for-like nutrition after evidence is 24.2% smaller than the
baseline nutrition prompt. The open-review case is 44.1% smaller because the
operational module is deferred until the application returns nutrition
evidence.

The baseline plain-text plan request also appended the 5,319-character schema.
The candidate native contract is 285 characters, a 94.6% reduction in that
adapter-only overhead.

## 3. Synthetic evaluation A–J

`tests/unit/asa03ModelIntelligence.test.ts` is the reusable suite.

| Case | Contract exercised |
|---|---|
| A | Greeting stays compact; no nutrition or kitchen module. |
| B | An open nutrition review alone does not inject the module. |
| C | Nutrition/kitchen detail loads after the matching observation. |
| D | Quantified objective policy is present, general, and free of the old anti-adaptation instruction. |
| E | Instructions, history and current user content stay separate. |
| F | Untrusted tool text remains outside trusted instructions. |
| G | ChatGPT plan receives native instructions and history; no full schema dump. |
| H | A narrow search can recover through the complete Vault index, read all candidates, and finish within the existing budget. |
| I | A greeting does not start a tool workflow. |
| J | Long history is bounded and the current request remains last. |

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

The candidate removes the conflicting instruction, adds the general completion
policy, exposes the complete Vault index as an adaptation path, and separates
trusted instructions from native history. It does not special-case chicken,
fabricate recipe content, change search semantics or raise budgets.

## 5. Verification

Run:

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/vitest run tests/unit/asa03ModelIntelligence.test.ts
./node_modules/.bin/vitest run tests/unit/shisoMultiRecipeCompletion.test.ts
./node_modules/.bin/vitest run tests/unit/chatGptPlanRouting.test.ts tests/unit/asa02ProviderReadiness.test.ts
./node_modules/.bin/vitest run tests/security
npm run build
```

The closure report records the exact commands, results and frozen candidate
hashes.
