# The Kitchen Codex — Roadmap

This roadmap describes product direction, not release dates or promised scope.
For published behavior, use the latest release and [CHANGELOG.md](CHANGELOG.md).
For current implementation facts, use the [documentation index](docs/README.md).

## Established capabilities

- **Native desktop foundation** — thin Electron shell, secure IPC, native Vault
  filesystem helper and owner-accepted Linux development builds.
- **Unified Recipe Vault** — My Recipe Vault, Markdown/YAML storage, optional
  Obsidian compatibility, Starter collection and local image handling.
- **Signature Edition design** — botanical editorial system, Fraunces/Plus
  Jakarta typography, light/dark themes and responsive Vault surfaces.
- **Recipe creation and management** — manual notes, web/text import, editable
  drafts, favorites, ratings, scaling and durable Vault writes.
- **Meal planning and shopping** — weekly plan, categorized shopping list and
  recipe-linked ingredient flow.
- **Cooking Mode and timers** — step-focused cooking surface, per-step timers and
  finished-state presentation.
- **SHISO** — unified conversational experience: recipe creation, editable draft
  handoff, images, nutrition, bounded conversation storage, explicit Save
  authorization and native ChatGPT-plan support in one continuous conversation.
  SCR-01, SCR-01-F3 and UI-04 (PR #125) merged the Culinary Studio baseline on
  `main`: an application-owned visual working recipe, pre-save staged image
  generation and one explicit Save transaction for recipe plus image. UI-04-F1
  (PR #126, `954de2a2989ef8c91c797ce57122a683b50c13a5`) merged and
  controlled-installed the accepted Culinary Studio polish (measurement
  preferences, image-control placement and responsive/editorial fixes); owner
  acceptance is recorded. KCI-01 recipe discovery/import is an active
  development candidate on top of that accepted baseline and awaits independent
  audit.
- **AI Studio and Image Atelier** — engineering exists for non-secret
  provider/model selection, capability visibility, connection diagnostics and
  the image workflow (quote, explicit confirmation, preview and canonical
  persistence).
- **Basic and Advanced Nutrition development** — deterministic local Basic
  calculation and an AI-assisted Advanced review/Apply capability on `main`.
- **Provider connection persistence** — session-only and encrypted desktop
  credential storage with provider-scoped isolation.
- **Security hardening** — SEC-1 runtime authority, session/bearer
  authentication, SSRF pinning, strict production script CSP, rate limits and
  Vault write confinement.

## Next flagship release objective

The Product Owner has approved **The Kitchen Codex v1.0.0 — Signature Edition**
as the next major public release target. It is planned, not released. No release
date, version bump or public installer is announced here; release authority
remains with the Product Owner.

## Current development priorities — Project Culinary Genius

Updated December 31, 2026. The accepted merged baseline for the active nutrition
and SHISO reliability candidate is
`0f345dc9d35eec49c0e92c66698ffed62be3cba5` (PR #139, Signature Edition UI
polish), which builds on the earlier controlled-installed baseline
`954de2a2989ef8c91c797ce57122a683b50c13a5` (PR #126, UI-04-F1 — Culinary
Studio Owner Acceptance Polish), built on UI-04
(`b01fb52125ee8e7c4853f4d5984efd2e386f7f53`, PR #125 — SHISO Culinary Studio),
which is built on SCR-01-F3
(`3b1ab7de1fdc4013c7b38731275143589c73d246`, PR #124), SCR-01
(`acce07a…`, PR #123), UI-03-F1 (`712fd361b3ed363d62e1ef70209198eb4b486cb1`,
PR #122), UI-03 (`4a4c0f67eeb54043eaff66d20d145111aa00418c`, PR #121), UI-02
(`e5a3a21cd57d4f8f400ccc653a18f53a14fcc7b3`, PR #120), RGI-01
(`20de118473174c86d32c9fcdea5925d9881163c3`, PR #119), UI-01-F1
(`1ec5845aaf42ae85e8b7c1e870406af770808293`, PR #118), Premium Vault
Intelligence / CKI-02 (`af912fd8b776d453e672c5546cacdcf7cbfc41c2`, PR #117),
and the earlier merged engineering baseline.

**SCR-01 — Conversational Recipe Reliability**, **SCR-01-F3 — Preserve
complete conversational recipe context**, **UI-04 — SHISO Culinary Studio** and
**UI-04-F1 — Culinary Studio Owner Acceptance Polish** are merged; UI-04-F1 is
owner-accepted and controlled-installed at
`954de2a2989ef8c91c797ce57122a683b50c13a5` for its accepted baseline scope.
The sole active implementation milestone is now:

1. **KCI-01 — SHISO Web Recipe Discovery and Import** — development candidate
   branch `feat/kci01-shiso-recipe-discovery-import` on the accepted
   `954de2a…` baseline. Adds a bounded provider-backed discovery contract
   (`discover_recipes`, provider-cited candidates only — never evidence,
   extraction or save) and an application-owned import path
   (`import_recipe`, direct owner URL or selected application-validated
   candidate) through the existing Recipe Grabber into the accepted UI-04
   Culinary Studio working recipe. Preserves source metadata/attribution,
   measurements, yield, ingredient alternatives, incomplete-import review
   gates, SSRF/redirect/rate-limit protections, explicit Save authorization and
   canonical Markdown/asset readback; preserves existing working drafts,
   conversation/Vault isolation and all existing SHISO/Culinary Studio
   behavior. The claim-level `research_culinary` evidence contract is
   unchanged; native ChatGPT-plan `webResearch` is proven as a configured
   capability and no silent paid-provider fallback is introduced. Automated/
   scripted verification only (no live paid-provider calls); independent audit
   pending; not merged, installed, deployed or released.

2. **NSR-01 — Nutrition & SHISO Flagship Reliability** — active local development
   candidate branch `feat/nsr01-nutrition-shiso-flagship-reliability` on the
   accepted `0f345dc9d35eec49c0e92c66698ffed62be3cba5` baseline (not merged,
   installed, deployed or released). Consolidates SHISO nutrition execution
   onto one synchronous application-owned review, fixes the owner-reported
   Sushi execution-integrity and follow-through failures and the Cajun Chicken
   Alfredo Analyze-vs-SHISO inconsistency, and adds general ingredient
   query/index correctness plus persistence/restart evidence. TKC-NSR-01-F1
   bound nutrition continuation to the live conversation, Vault, recipe,
   review revision and authorization and added the 15-line Sushi native restart
   harness. TKC-NSR-01-F2 removes the model-prose/`task_intent` automatic
   mutation fallback, requires application-owned current-task authority, offers
   an explicit Resume Nutrition action for ambiguous follow-up recovery and
   hardened the desktop harness to assert both process health commits against
   the exact candidate. TKC-NSR-01-F3 replaces conditional task-intent blocking
   with positive application-owned current-turn nutrition execution authority
   bound to conversation, Vault, recipe, review revision and operation scope;
   denies unauthorized nutrition execution by default across investigation,
   source selection, corrections, cooking, completion, Apply and
   nutrition-bearing Save; offers bounded application-owned task actions for
   unclassified requests; and adds the complete adversarial classification
   matrix with/without prior pending binding. Automated verification only;
   independent re-audit, controlled installation and live configured-provider
   acceptance remain required. See
   `/home/bandit/Documents/Obsidian-Vault/OpenCode Chats/TKC-NSR-01-F3-IMPLEMENTATION.md`
   for the F3 manifest and acceptance procedure.

### Architect-verified engineering status

The following merged engineering work is distinct from live-provider product
acceptance. Merged status does not claim live-provider validation where that
validation remains deferred.

- **ACI-02 through ACI-06** — merged via PRs #98–102.
- **ASA-02 through ASA-06** — merged via PRs #106–112, including repairs.
- **Image Atelier** — PR #109.
- **Premium AI Studio** — PR #110.
- **Connected Vault Intelligence** — PRs #114–116.
- **Premium Vault Intelligence (CKI-02)** — PR #117, owner-accepted.
- **Recipe Grabber (UI-01)** — PR #118, owner-accepted.
- **RGI-01 — Recipe Grabber Reliability** — PR #119, owner-accepted.
- **UI-02 — Signature Edition Recipe Editor & Creation Workspace** — PR #120,
  installed and owner-accepted at the supplied baseline.
- **UI-03 — Signature Edition Recipe Index** — PR #121, installed and
  owner-accepted.
- **UI-03-F1 — Recipe Index owner acceptance polish** — PR #122, installed and
  owner-accepted at the supplied baseline.
- **SCR-01 — Conversational Recipe Reliability** — merged via PR #123 at
  `acce07a…`, built on the UI-03-F1 baseline.
- **SCR-01-F3 — Preserve complete conversational recipe context** — merged via
  PR #124 at `3b1ab7de1fdc4013c7b38731275143589c73d246`;
  controlled-installed and verified. Owner acceptance remains separate from
  automated verification.
- **UI-04 — SHISO Culinary Studio** — merged via PR #125 at
  `b01fb52125ee8e7c4853f4d5984efd2e386f7f53`; controlled-installed and verified
  for its baseline scope. Owner acceptance of the studio polish remains separate
  from automated verification.
- **UI-04-F1 — Culinary Studio Owner Acceptance Polish** — owner-accepted;
  merged via PR #126 at `954de2a2989ef8c91c797ce57122a683b50c13a5` and
  controlled-installed/verified for its accepted baseline scope.
- **KCI-01 — SHISO Web Recipe Discovery and Import** — development candidate on
  `feat/kci01-shiso-recipe-discovery-import` based on the accepted `954de2a…`
  baseline; automated/scripted verification only, independent audit pending.
  Not merged, installed, deployed or released.
- **NSR-01 — Nutrition & SHISO Flagship Reliability** — development candidate on
  `feat/nsr01-nutrition-shiso-flagship-reliability` based on the accepted
  `0f345dc9d35eec49c0e92c66698ffed62be3cba5` baseline; F1–F3 audit remediations
  address the confirmed live-binding and implicit-authority blockers with
  positive application-owned execution authority. Automated/scripted
  verification only; live configured-provider acceptance and independent
  re-audit pending. Not merged, installed, deployed or released.
- **AI Studio and Image Atelier engineering** — Premium AI Studio PR #110 and
  Image Atelier PR #109 capability exists on `main`, with the provider and image
  program work listed above.
- **Meal Planner and Shopping List redesign** — PR #22.
- **Signature Cooking Mode** — PR #29.

Nutrition refinement and SHISO live-provider refinement remain deferred; no
new live-provider completion claim is made here.

### CKI and approved UI modernization status

| Milestone | Status | Outcome |
|---|---|---|
| CKI-01 F1–F5 — Connected Vault investigations | Merged through `7421ffa…` (F1–F2 in the CKI-01-F2 baseline; F3–F5 via PR #116); automated verification complete | Bounded read-only `investigate_vault_recipes` compare/similar/shared investigations, evidence completion/orchestration, nutrition routing parity, no-Vault authority, evidence completeness and owner recipe-selection preservation. |
| CKI-01 live-provider acceptance | **Deferred — not complete** | Live-provider validation of the final merged candidate is not claimed. F1's 9/9 synthetic-Vault live run used investigation-only instrumentation and a final-candidate rerun was blocked when OAuth refresh-token rotation invalidated the stored production session. F2–F5 were verified with offline/scripted synthetic providers, automated tests, typecheck and build only. The F2 executable boundary intentionally rejects prose-mixed tool requests as `INVALID_RESPONSE`; F3 bounded diagnostics did not capture raw provider output, so the exact malformed payload was not established. Any further native-provider contract work or live acceptance remains deferred and outside the current SCR-01 scope. |
| CKI-02 — Premium Vault Intelligence Workspace | **Owner-accepted** — merged via PR #117 at `af912fd…`; controlled desktop installation verified | Dedicated full-page workspace in the existing shell: actual Vault statistics/distributions and metadata gaps; direct CKI-01 similar/shared relationship evidence with explicit recipe opening; preserved metadata recovery and batch safety; collection-wide image inventory with safe explicit image recovery. |
| UI-01 — Recipe Grabber | **Owner-accepted** — merged via PR #118 at `1ec5845…`; controlled desktop installation verified at the exact merged commit | Full-page Signature Edition import and review workspace integrated into the existing shell: staged import/review flow, preserved URL/text/HTML import, sample links, progress and blocked-site fallback, editable recipe metadata, actual imagery and visual/Recipe Markdown previews, optional local image storage, Open in Editor, explicit Save to Vault and stale-async protection. Owner feedback on real-world extraction and saving is addressed by RGI-01. |
| RGI-01 — Recipe Grabber Reliability | **Owner-accepted** — merged via PR #119 at `20de118473174c86d32c9fcdea5925d9881163c3`; controlled desktop installation verified | Reliable deterministic extraction from structured JSON-LD and common recipe-card markup; safe entity decoding; preserved ingredient alternatives and yield ranges; honest incomplete/access/network/provider/extraction outcomes; explicit review choices; natural Recipe Markdown wording; real-website compatibility benchmark. Controlled-installed at the exact merged main commit and owner-accepted. |
| UI-02 — Signature Edition Recipe Editor & Creation Workspace | **Owner-accepted** — merged via PR #120 at `e5a3a21cd57d4f8f400ccc653a18f53a14fcc7b3`; installed and owner-accepted at the supplied baseline | Unified full-page Signature Edition authoring workspace for New Recipe and Edit Recipe inside the existing shell: editorial cookbook composition, theme-aware surfaces, desktop two-column and responsive mobile layouts, preserved Visual Editor and editable Recipe Markdown modes, natural Save Note to Vault language, lossless mode switching, and full preservation of recipe metadata, nutrition, imagery, yield/source fidelity, RGI-01 importer handoff and canonical Vault save boundaries. |
| UI-03 — Signature Edition Recipe Index | **Owner-accepted** — merged via PR #121 at `4a4c0f67eeb54043eaff66d20d145111aa00418c`; installed and owner-accepted | Modernizes the existing Dataview Table destination into an elegant, searchable and sortable editorial index over the one active Recipe Vault: theme-aware semantic tokens across all four themes, collection count, shared search/filter controls with visible clearable active filters, compact recipe photography with neutral placeholders, canonical numeric/duration sorting with honest missing/unrecognized values, preserved descriptive yields/rating provenance, accessible keyboard sort controls, responsive desktop/mobile layout without page-wide horizontal overflow, preserved recipe opening and direct Cooking Mode actions, and reused shared image-safety/Vault-asset contracts. |
| UI-03-F1 — Recipe Index owner acceptance polish | **Owner-accepted** — merged via PR #122 at `712fd361b3ed363d62e1ef70209198eb4b486cb1`; installed and owner-accepted at the supplied baseline | Repaired owner acceptance findings in the Recipe Index: one clean theme-aware search focus outline, constrained table tracks with readable wrapping and no clipped actions, and one index sorting authority with the redundant drawer Sort By hidden only on Recipe Index. |
| SCR-01 — Conversational Recipe Reliability | **Merged** — PR #123 at `acce07a…` | Unified SHISO recipe creation in one continuous conversation with model-led `create_recipe_draft` handoff, preserved identity/corrections/yield/image intent, explicit save authorization, canonical Vault save/readback and Image Atelier boundaries. Automated/scripted verification only; no live-provider acceptance claim. |
| SCR-01-F3 — Preserve complete conversational recipe context | **Merged and controlled-installed** — PR #124 at `3b1ab7de1fdc4013c7b38731275143589c73d246` | Preserves the complete relevant proposal in provider-bounded history/context through conversion and save, with provider-bound prompt inspection and long-recipe fidelity. Owner acceptance remains separate. |
| UI-04 — SHISO Culinary Studio (Unified Conversational Recipe and Image Architecture) | **Merged and controlled-installed** — PR #125 at `b01fb52125ee8e7c4853f4d5984efd2e386f7f53`; owner acceptance of F1 polish separate | One authoritative application-owned working recipe per active conversation + Vault; conversational proposal → visual editable working recipe → pre-save image quote/confirmation/preview → explicit Save → canonical readback. Reuses existing proposal identity, save authorization, pricing/security boundaries and canonical persistence; adds atomic recipe + staged-image save with collision/orphan/stale-Vault protection, truthful partial-failure reporting, stable identity across refinement/retry/save, conversation/Vault isolation, responsive desktop/tablet/mobile Culinary Studio across all four Signature themes, and preservation of existing SHISO/nutrition/kitchen features. Automated/scripted verification only; no live-provider acceptance claim. |
| UI-04-F1 — Culinary Studio Owner Acceptance Polish | **Owner-accepted** — merged via PR #126 at `954de2a2989ef8c91c797ce57122a683b50c13a5`; controlled-installed and verified | Owner acceptance polish on top of UI-04: image-confirmation, progress, quote/pricing, error and retry/cancel controls placed directly below the photograph (one control set, no duplicate provider calls); empty-photo placeholder separated from the working-recipe title while preserving the generated-image title overlay; compact mobile header spacing fixed; persistent Measurement Preferences (US Customary, Metric, No preference) under Vault Settings via the existing SettingsAdapter. Stored preference applies automatically to newly generated recipes in SHISO and the AI Studio/Create for Me generation contract, propagates through provider prompts (ingredients, instructions and temperatures) with practical culinary quantities, supports explicit per-recipe overrides, preserves refinement units, and never rewrites imported, existing Vault or already-approved working recipes. Automated/scripted verification and desktop/mobile screenshots across all four themes; owner-accepted, merged via PR #126 and controlled-installed at `954de2a…`; no broader deployment or release. |
| KCI-01 — SHISO Web Recipe Discovery and Import | **Development candidate** on `feat/kci01-shiso-recipe-discovery-import`; independent audit pending; not merged/installed/released | Bounded provider-backed web recipe discovery (`discover_recipes`: provider-cited search candidates only, no fabricated URLs/titles/attributions, no silent fallback) and application-owned import (`import_recipe`: owner-supplied direct URL or selected application-validated candidate) through the existing Recipe Grabber into the accepted Culinary Studio working recipe. Preserves source attribution/source URL/yield/measurements/metadata, authored ingredient alternatives, incomplete-import review requirements, image provenance rules, SSRF/redirect/rate-limit protections, explicit Save authorization and canonical save/readback; preserves existing working drafts, conversation/Vault isolation and existing SHISO/nutrition/kitchen behavior. Automated/scripted verification only; no live paid-provider calls. |
| NSR-01 — Nutrition & SHISO Flagship Reliability | **Development candidate** on `feat/nsr01-nutrition-shiso-flagship-reliability` based on accepted `0f345dc9d35eec49c0e92c66698ffed62be3cba5`; F3 audit remediation local candidate; independent re-audit and live configured-provider acceptance pending; not merged/installed/released | One synchronous SHISO nutrition owner seeded from the card; verified complete-review Apply/Save and canonical Markdown readback; TKC-NSR-01-F3 positive application-owned current-turn nutrition execution authority bound to conversation/Vault/recipe/review revision/operation scope, default-deny across all nutrition entry points and classifications, bounded write/Resume/Start task actions, misclassification matrix with/without binding, preserve authorized autonomous requests, read-only questions and ordinary recipe saves; Analyze with SHISO shares validated Tier-C unresolved-line estimates when AI-first fails; general query projection/aliases and deterministic anchor index plus bounded review memo; genuine frying/discarding cooking-retention boundary; mounted adversarial regressions, 15-line Sushi fixture and strengthened real Electron desktop restart with exact candidate-commit assertions and identical Markdown/coverage/totals. Automated/scripted verification only; live provider acceptance remains explicitly required. |

The think tank synthesis remains approved as forward direction. ACI nutrition,
Nutrition refinement and SHISO live-provider work below are retained for
program context and remain deferred outside the current KCI-01 assignment.

**Owner mandate: take the gloves off SHISO. Guard the data, not the intelligence.**
SHISO is the culinary intelligence connecting TKC's features. Give it maximum
culinary reasoning, research, creativity and authorized task autonomy; keep
identity, permission, calculation, provenance and persistence deterministic.
Stop ingredient-specific patch cycles and unnecessary conversational gates.
The [SHISO Intelligence-First Game Plan](docs/SHISO-Intelligence-First-Gameplan.md)
defines the engineering contracts and phase exit criteria. The
[Master Culinary Companion Blueprint](docs/SHISO-Master-Culinary-Companion-Blueprint.md)
consolidates Claude, Astra, Dot and Muse's research into the target architecture,
culinary excellence standard, prompt experiments and acceptance benchmark.
**One chef, one trusted executor. Optimize for time at the table, not time in the app.**

**One active milestone at a time.** NSR-01 — Nutrition & SHISO Flagship
Reliability is the active implementation candidate on
`feat/nsr01-nutrition-shiso-flagship-reliability` (based on the accepted
`0f345dc9d35eec49c0e92c66698ffed62be3cba5` main baseline). KCI-01 remains the
earlier development candidate history on
`feat/kci01-shiso-recipe-discovery-import`; CKI-01 live-provider acceptance,
independent NSR-01 audit, controlled installation and live SHISO/nutrition
provider acceptance remain required and are not implied by automated tests.

| Milestone | Status | Outcome |
|---|---|---|
| ACI-01 — Live Nutrition Intelligence / Trusted Execution | Deferred (not active in KCI-01) | Close F2's receipt, formatting and rename integrity defects, reconcile candidate fingerprints, prove native-provider nutrition and authorized save/reopen. |
| ACI-02 — Unified SHISO Intelligence Foundation | Merged engineering via PR #98; live-provider acceptance not claimed | Establish the culinary core early, modular instructions, knowledge authorities, one continuous conversation and provider-neutral capability execution. Live-provider acceptance remains deferred. |
| ACI-03 — Master Culinary Expertise | Merged engineering via PR #99; live-provider acceptance not claimed | Advance an already intelligent companion: professional judgment, creative composition, food science, troubleshooting, teaching and controlled local personalization. |
| ACI-04 — Autonomous Research | Merged engineering via PR #100; live-provider acceptance not claimed | Independently investigate unfamiliar ingredients and techniques with authoritative evidence, bounded fallback and transparent uncertainty. |
| ACI-05 — Agentic Kitchen | Merged engineering via PR #101; live-provider acceptance not claimed | Complete authorized multi-step tasks across existing Vault, meal planning, shopping, Cooking Mode and AI Studio with verified operation outcomes. |
| ACI-06 — Flagship SHISO Experience | Merged engineering via PR #102; live-provider acceptance not claimed | Natural conversation, context continuity, local personalization, voice, responsiveness and premium companion presentation. |

### ACI delivery slices (merged engineering reference)

ACI-02 through ACI-06 engineering was merged via PRs #98–102. The slice summary
below is retained as implementation context for that merged work; it is not an
active milestone, and live-provider acceptance/refinement remains deferred as
described above.

| Slice | Measurable outcome |
|---|---|
| 02A — Intelligence baseline | 15–25 representative cases, exact prompt/model/provider route, quality, latency and task evidence. |
| 02B — Unleash SHISO | Compare existing, compact and richer core prompts; separate culinary knowledge from application facts; defer operational modules. Demonstrate improvement without integrity regression. |
| 02C — Unified conversation | Advice → draft → correction → authorized save in one thread. Retain creation, images, nutrition, history and manual Vault creation. |
| 02D — Capability/provider foundation | Model-led discovery, normalized outcomes, verified native/text adapters and natural synthesis where beneficial. Prove compound workflows. |

The blueprint defines flexible culinary excellence behaviors (Lab Method,
Mentor, Quiet Sous-Chef and Deterministic Palate), later capability integration,
and a benchmark expanding toward 50 cases. New concepts such as Dish Genealogy,
Heirloom Rescue and Culinary Dojo remain future considerations, not launch scope.

### Approved product decisions

- **Unified SHISO:** remove the separate Create with SHISO mode, Create recipe
  button in SHISO Chat and mode-switching UI in ACI-02. Preserve the creation
  engine, editable drafts, images, nutrition, historical conversations, task
  identity and write authorization. Keep manual New Recipe Note in the Vault.
  Specialized internal task states may remain; users should not manage them.
  SCR-01/SCR-01-F3 merged the unified conversational recipe-creation/draft
  handoff; UI-04 replaces the draft/image presentation with one authoritative
  visual working-recipe studio without adding a separate user-facing mode.
- **Spice Rack:** retired from the active and future roadmap. Do not build a
  replacement pantry inventory. Preserve SHISO's culinary spice knowledge.
  Any existing interface or code removal must be separately scoped, with user
  data preserved; do not interrupt the active milestone.
- **One local Recipe Vault:** standalone-first onboarding, optional Obsidian,
  persistent local Markdown/YAML storage, optional collections and Signature Nine.
- **Ask My Kitchen:** retired as a separate product direction in favor of SHISO;
  verify existing implementation before any separately authorized removal.
- **Free core, premium intelligence:** Basic Nutrition remains AI-free; preserve
  provider-neutral AI, ChatGPT plan and BYOK support subject to entitlement,
  provider terms and final commercial approval.

### ACI acceptance and architecture

AI reasons, researches, proposes and chooses tools; deterministic application
code validates and executes authorized operations. Explicitly requested
substantive edits remain available; formatting-only changes must preserve
authored meaning by construction. Do not emulate general culinary semantics
with expanding token heuristics. Bind operation receipts to actual recipe,
revision and mutation; report partial outcomes truthfully and require canonical
write/readback for save claims.

Prefer authenticated USDA evidence, then verified external evidence and
clearly labeled authorized estimates. Missing nutrients are not zero. Preserve
the change log, restoration, working/committed distinction, user authorization,
entitlement, provider pricing rules and security boundaries.

ACI-01 requires actual configured-provider nutrition completion and authorized
Apply/Save/reopen; the general native SHISO structured-turn capability gap
must be verified and resolved or explicitly escalated if it blocks acceptance.
ACI-02 requires natural-language creation, refinement and saving in one
conversation, with task continuity and correct destination. Use the phase
exit criteria and Culinary Intelligence Benchmark in the
[game plan](docs/SHISO-Intelligence-First-Gameplan.md). Synthetic tests and test
counts alone are not live acceptance.

### Development game plan

**Build → Audit → Integrate → Install → Use → Improve.**

Fix systemic contracts, not isolated apples-and-oranges examples. Freeze
candidate identity and establish exclusive worktree ownership. Share physical
manifest/diff artifacts and pin locale, baseline and Git diff options; compare
per-file hashes and normalized patch bytes before diagnosing candidate drift. Use focused
verification, a separate independent Luna audit, required hosted CI on the
exact candidate, owner-authorized integration/installation, verified rollback
and real-world owner acceptance. Let owner testing finish before assigning
more work. Do not reopen accepted areas absent material regressions, launch
unrequested audit loops, or expand the active milestone. Backlog nonblocking
issues and preserve existing functionality unless explicitly retired.

## Road to 1.0 after Project Culinary Genius

The following sequence is proposed, subject to owner approval; no additional
implementation is authorized by this document.

1. AI Studio / Atelier — refine existing creative recipe and image workflows.
2. Core kitchen integration — collections within one Vault, planning, shopping,
   Cooking Mode, timers, Living Library and import/export.
3. Product refinement — Signature Edition consistency, accessibility,
   onboarding, performance and separately scoped obsolete-feature removal.
4. Distribution and commercial readiness — supported-platform installers,
   upgrade/rollback, backup/recovery, documentation, website, privacy,
   security, support and approved commercial terms.
5. Owner-accepted v1.0.0 release candidate and explicit release authorization.

Desktop-first distribution is recommended; the final platform matrix remains
subject to owner approval. Shared core and optional Obsidian/mobile paths are
preserved. Mobile/PWA, additional integrations and commercial packaging remain
conditional, not public shipping promises.

## Out of current scope

- Spice Rack or replacement pantry inventory.
- Kitchen Codex Cloud or cloud synchronization at launch.
- Public multi-user hosted service.
- Unapproved mobile/platform expansion.
- Unlimited or free AI usage.
- Community ratings or fabricated aggregate data.
- Unauthorized paid image or AI operations.

## Status language

- **Published** — available in a tagged release.
- **Current main** — merged and verified in the repository, not necessarily
  released.
- **Owner-accepted** — exercised in the owner's native environment; not a public
  distribution claim.
- **Development** — present but still subject to audit, acceptance or release
  gating.
- **Future/conditional** — direction only; no shipping promise.

See [docs/README.md](docs/README.md) for the authoritative status documents.
