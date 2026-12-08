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
- **SHISO** — current Chat and Create surfaces (unification planned), bounded conversation storage, recipe and
  nutrition tools, explicit Save authorization and native ChatGPT-plan support.
- **AI Studio** — non-secret provider/model selection, capability visibility and
  connection diagnostics.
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

Updated December 7, 2026. The installed development baseline is PR #94
(`fe91bf99591fe443f44a429d8492223a0aa44eae`). Owner acceptance exposed
remaining execution and recipe-integrity defects. ACI-01-F2 remains in
architectural closure and independent verification; no corrected candidate is yet
accepted or released. The think tank synthesis is approved as forward direction,
not a new active implementation assignment.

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

**One active milestone at a time.** Only ACI-01 is in implementation.

| Milestone | Status | Outcome |
|---|---|---|
| ACI-01 — Live Nutrition Intelligence / Trusted Execution | In progress | Close F2's receipt, formatting and rename integrity defects, reconcile candidate fingerprints, prove native-provider nutrition and authorized save/reopen. |
| ACI-02 — Unified SHISO Intelligence Foundation | Owner-approved next | Establish the culinary core early, modular instructions, knowledge authorities, one continuous conversation and provider-neutral capability execution. |
| ACI-03 — Master Culinary Expertise | Planned | Advance an already intelligent companion: professional judgment, creative composition, food science, troubleshooting, teaching and controlled local personalization. |
| ACI-04 — Autonomous Research | Planned | Independently investigate unfamiliar ingredients and techniques with authoritative evidence, bounded fallback and transparent uncertainty. |
| ACI-05 — Agentic Kitchen | Planned | Complete authorized multi-step tasks across existing Vault, meal planning, shopping, Cooking Mode and AI Studio with verified operation outcomes. |
| ACI-06 — Flagship SHISO Experience | Planned | Natural conversation, context continuity, local personalization, voice, responsiveness and premium companion presentation. |

### ACI-02 delivery slices (sequential after ACI-01 acceptance)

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
- **Spice Rack:** retired from the active and future roadmap. Do not build a
  replacement pantry inventory. Preserve SHISO's culinary spice knowledge.
  Any existing interface or code removal must be separately scoped, with user
  data preserved; do not interrupt ACI-01 or ACI-02.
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
