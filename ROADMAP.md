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

Updated December 6, 2026. The development baseline includes the merged PR #91
nutrition reliability repair (`1c522c37ecb73e888b3ab59d5316584d54c3fbe3`),
independently verified and installed in the owner's environment. Live acceptance
identified remaining ingredient matching, portion discovery and AI execution
failures. Engineering and installation success are not full live acceptance.

**One active milestone at a time.** The following is the active product direction;
only ACI-01 is currently in implementation.

| Milestone | Status | Outcome |
|---|---|---|
| ACI-01 — Live Nutrition Intelligence | In progress | Reliable AI execution, source-first ingredient and portion resolution, bounded fallback, authorized calculation/save and consistent entry points. |
| ACI-02 — Unified SHISO Conversational Architecture | Owner-approved next | One continuous conversation per thread; recipe creation, refinement, images, nutrition and authorized saving without switching modes. |
| ACI-03 — Advanced Culinary Expertise | Planned | Complete professional-quality recipes, food science, techniques, substitutions, flavor pairing and troubleshooting. |
| ACI-04 — Autonomous Research | Planned | Bounded authoritative research, intelligent fallback, transparent provenance and uncertainty. |
| ACI-05 — Agentic Kitchen | Planned | Connected authorized tasks across existing Vault, meal planner, shopping list, Cooking Mode and AI Studio. |
| ACI-06 — Flagship SHISO Experience | Planned | Natural conversation, context continuity, personality, responsiveness and consistent companion design. |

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

AI reasons, investigates and chooses tools. Deterministic application code
retains identity, validation, calculations, provenance, persistence and
permission authority. Prefer appropriate authenticated USDA data and portions;
use verified external evidence or clearly labeled authorized estimates when
needed. Missing nutrients are not zero. Preserve the nutrition change log,
restoration, committed/working distinction and explicit Save or applicable
scoped standing nutrition authority.

ACI-01 must demonstrate live nutrition behavior across recipe chat, Advanced
Nutrition and individual ingredient assistance. Do not hardcode ingredient
exceptions or invent evidence to force coverage. ACI-02 must demonstrate
context-preserving creation, refinement and saving in the same conversation,
without accidental generation, stale drafts or cross-thread/Vault writes.
Synthetic tests alone do not establish live AI acceptance.

### Development game plan

**Build → Audit → Integrate → Install → Use → Improve.**

Use small, outcome-driven assignments, focused independent verification,
required hosted CI on the exact candidate, owner-authorized integration and
installation, verified rollback and real-world owner acceptance. Backlog
unrelated nonblocking issues; stop on material regression, security or data
integrity failure. Preserve existing functionality unless explicitly retired.
Do not expand the active milestone or bypass required checks.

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
