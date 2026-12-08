# Project Culinary Genius — SHISO Intelligence-First Game Plan

**Owner direction adopted December 7, 2026.** This is the forward engineering and product decision for SHISO, not a claim of shipped capabilities or authorization to start additional milestones. [Root roadmap](../ROADMAP.md) governs sequencing; [engineering guide](../AGENTS.md) governs integration and security.

## 1. Product mandate — take the gloves off SHISO

SHISO is the culinary intelligence connecting The Kitchen Codex's existing features, not a chatbot bolted onto a recipe manager. The target is a professional-quality personal culinary companion: one natural conversation, capable reasoning, research, creativity and authorized multi-step execution.

**Guard the data, not the intelligence.** Let the model understand language, culinary intent, ingredients, preparation, alternatives, techniques, substitutions and uncertainty. Let deterministic application code own permissions, identity, schemas, calculations, provenance, transactions and persistence. Do not attempt to recreate general culinary understanding using an ever-growing collection of ingredient exceptions, token inventories, regular expressions or mandatory conversational pathways.

### Nonnegotiable design principles

- Intelligence first: use model reasoning to interpret requests and determine the next useful action.
- Autonomy by default within the requested and authorized task: plan, investigate, select tools, resolve ambiguity when defensible, apply eligible changes and finish without asking the user to approve every ingredient or step. Clarify only when material intent, risk or permission cannot be resolved.
- Tools, not handcuffs: provide expressive, bounded application-owned capabilities; do not introduce unnecessary mode switches, scripted intent gates or repeated approval prompts.
- Truthful execution: distinguish proposals, working changes, applied results, no-ops, refusals, failed actions and verified saved state. Never claim a mutation or persistence from model prose or tool invocation alone.
- Outcome-first acceptance: measure actual culinary quality, task completion and native-provider behavior alongside deterministic engineering and security tests.
- Preserve existing functionality and user data unless separately retired and authorized. No broad rewrite, no parallel feature program and no cloud sync at launch.

## 2. Architecture and authority

**Culinary reasoning → scoped task plan → application-owned capabilities → verified execution receipts → conversational result.**

The model may propose structured changes, including substantive ingredient or recipe rewrites when the request authorizes them. The application validates scope and schema, binds actions to the active Vault/session, recipe, intended revision and mutation, and executes via existing canonical owners. No direct model filesystem access, arbitrary network access, entitlement bypass, silent provider substitution or unapproved paid operation.

- **Task authority:** one continuous conversation per thread, contextual entry points, explicit task identity, cancellation and stale-state rejection. Internal specialized task states are allowed; users should not have to manage modes.
- **Operation truth:** record outcomes per attempt and per batch item against the actual live target and revision. Reconcile only equivalent successful retries. Report partial success and unresolved refusals together. A no-op is not a save. Report persistence only after successful canonical write and readback.
- **Editing:** deterministic formatting operations must preserve authored quantities, ingredient associations, alternative grouping, optionality, preparation, negation and serving instructions by construction. Refuse ambiguous formatting-only or name-only changes rather than guessing semantic equivalence. Keep expressive, explicitly authorized substantive editing available, with visible working changes and the existing save/restore pathway. Do not substitute a rigid parser for model reasoning.
- **Nutrition:** keep Basic deterministic and AI-free. Advanced uses appropriate authenticated USDA identity and direct authored mass/portions first, then verified external evidence when available, then labeled defensible estimates. Unresolved remains unresolved when necessary; missing nutrients are not zero. AI chooses and investigates; deterministic calculators aggregate and persist provenance. Preserve review/committed distinction, change history and restoration.
- **Authorization:** a clear user request can authorize a bounded multi-step task using existing valid authority contracts; do not demand redundant confirmations. Save authorization, scoped standing nutrition consent, product entitlement, provider pricing/confirmation and revocation still apply. No silent grant expansion. A material new destructive, costly or unauthorized action must not be inferred from general conversation.
- **Provider parity:** verify actual capabilities of each supported adapter, including the native ChatGPT plan. A provider that lacks native structured output may use a bounded validated text adapter if supported and independently approved; never misadvertise capability, bypass validation or silently fall back to another paid provider. Explicitly report unavailable capabilities and recover appropriately.

## 3. Phases and exit criteria

One active milestone at a time. Phase outcomes are requirements for future assignments, not permission to implement the entire plan now.

| Phase | Scope and exit criteria |
|---|---|
| **ACI-01 — Live Nutrition Intelligence / trusted execution** (active) | Finish the current F2 architectural closure only. Reconcile candidate fingerprints, verify operation receipts, conservative formatting and rename integrity. Carry forward accepted reanalysis, direct mass, cross-recipe save protection and canonical persistence. Demonstrate real Advanced nutrition completion and authorized Apply/Save/reopen using representative original owner recipes and the configured native provider; investigate the known general SHISO structured-turn capability gap. Do not declare live acceptance from scripted provider tests or reduced fixtures. If the native execution gap prevents the requested workflow, resolve or explicitly escalate it as an acceptance blocker, not a hidden success. |
| **ACI-02 — Unified SHISO Conversational Architecture** (owner-approved next) | One conversation per thread, no separate Create with SHISO mode or Create Recipe button in SHISO Chat. Keep manual New Recipe Note in the Vault, generation/draft/image/nutrition/save functionality, history and task identity. Unify provider orchestration and task context while preserving current boundaries. Demonstrate ordinary natural-language creation, refinement, image and nutrition requests and authorized save in the same conversation, including interruptions, follow-up corrections and re-entry. |
| **ACI-03 — Advanced Culinary Expertise** (planned) | Professional-level recipes, techniques, food science, flavor pairing, substitutions, troubleshooting, cuisine knowledge and dietary adaptations. Evaluate quality, feasibility, clarity, safety and preservation of user constraints on representative dishes; use model reasoning rather than brittle culinary rules. |
| **ACI-04 — Autonomous Research** (planned) | Let SHISO investigate appropriate authoritative sources, cross-check identities and evidence, cite provenance, handle conflicting/absent sources and use clearly labeled estimates when justified. Preserve existing network/security and provider permissions. Demonstrate a genuinely unfamiliar ingredient or technique resolved without user babysitting. |
| **ACI-05 — Agentic Kitchen** (planned) | Orchestrate authorized workflows across the existing Recipe Vault, meal planner, shopping list, Cooking Mode, timers and AI Studio. Demonstrate end-to-end multi-recipe tasks, correct destinations, scoped authorization, partial failure recovery and verified outcomes. No replacement pantry inventory. |
| **ACI-06 — Flagship SHISO Experience** (planned) | Premium conversational experience, continuity, voice, responsiveness, accessible companion presentation and appropriate local personalization. Demonstrate natural uninterrupted work, understandable progress and accurate status without unnecessary controls. |

After Project Culinary Genius: AI Studio / Atelier, core kitchen integration, product refinement, distribution/commercial readiness, then owner-accepted Signature Edition v1.0.0 release candidate. Preserve the current roadmap's separate approval gates, platform constraints and retired-feature decisions (Spice Rack and separate Ask My Kitchen). No release date or new feature shipping promises.

## 4. SHISO Culinary Intelligence Benchmark

Use representative real workflows in disposable Vaults for engineering and real configured-provider sessions for owner acceptance. Owner testing must finish before issuing another implementation assignment. Keep test inputs and evidence free of private recipe or account data in public reports.

| Challenge | Acceptance evidence |
|---|---|
| Nutrition completion | Resolve reasonable ingredients without repetitive prompts; explain sourced vs estimated contributions; correct totals and coverage; verify saved Markdown and reopened state. |
| Editing | Improve a complex ingredient list without losing authored meaning; explicitly requested substantive edits work; refused actions are truthful; no wrong-recipe writes. |
| Creation/refinement | Produce a complete cookable recipe with sensible proportions, timing and instructions; incorporate conversational corrections. |
| Culinary troubleshooting | Explain causes and practical fixes, with technically sound advice and appropriate food safety. |
| Substitution/adaptation | Respect user constraints and preserve culinary function; explain meaningful tradeoffs. |
| Research | Investigate unfamiliar items using reliable evidence; disclose limitations instead of inventing records or sources. |
| Agentic task | Complete an authorized multi-step workflow with verified per-action outcomes, bounded recovery and no duplicate writes. |
| Conversation | Retain relevant task context across follow-ups and interruptions without accidental generation or stale draft selection. |

Apply the relevant subset to each phase. Do not invent numeric performance targets or claim that all challenges are implemented now. The benchmark complements, not replaces, CI, security tests and independent audit.

## 5. Development game plan

**Build → independent audit → owner-authorized integrate → install → owner use → improve.**

- Freeze the exact candidate after focused verification. Record baseline, paths, reproducible manifest and diff hashes, and exclusive writer ownership; audit the exact frozen bytes. Reconcile any drift before proceeding.
- The implementation agent can vary by assignment. The independent auditor is the designated separate Luna session, not an implementer subagent instructed to use that name. No autonomous audit loops.
- Repair systemic contract failures, not individual ingredient examples. Do not reopen accepted areas without evidence of a material regression. Keep unrelated issues in the backlog, with security/data-integrity and essential active-milestone failures treated as blockers.
- Prefer focused behavioral probes and regressions locally, with comprehensive required hosted CI on the exact integration candidate. Test counts alone are not product acceptance. Disclose provider limitations, unresolved behavior and test failures.
- Preserve rollback, local Vault data, credentials and canonical write authority. No unauthorized integration, merge, installation, deployment or release.
- Finish ACI-01 before starting ACI-02. Do not interrupt the current F2 implementation or modify its worktree to adopt this documentation.

## 6. Instruction for every future agent handoff

Read this game plan, the current root roadmap and AGENTS.md before planning or coding SHISO. Carry the intelligence-first mandate and phase exit criteria into every assignment. When an approach restricts useful culinary reasoning, explain the concrete security, integrity or entitlement requirement it protects; otherwise prefer a simpler tool contract. If prior historical planning conflicts with this decision, follow this current owner direction without treating future capabilities as shipped behavior.

**SHISO reasons. TKC executes and verifies. The user remains in control.**
