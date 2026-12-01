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
- **SHISO** — Chat and Create surfaces, bounded conversation storage, recipe and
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

## Current development priorities

- **Repository modernization** — clear product documentation, contributor
  guidance, engineering authority and discoverable architecture.
- **Architectural simplification** — dependency direction, conversation
  lifecycle ownership and maintainable composition boundaries.
- **SHISO conversation lifecycle consolidation** — one authoritative lifecycle
  while preserving the existing Chat/Create surfaces.
- **Advanced Nutrition intelligence and usability** — broader real-world
  ingredient review, clearer provenance and safer Apply flows.
- **SHISO and AI Studio refinement** — provider reliability, capability clarity
  and a coherent companion experience.
- **Flagship product polish** — editorial consistency, accessibility,
  responsive behavior and cooking-focused details.
- **Native distribution readiness** — packaging, prerequisites, install
  experience and release controls for supported platforms.

## Future or conditional direction

These are directions under consideration, not commitments:

- Collections refinement for named groups, cuisines and dietary collections.
- Spice Rack inventory and seasoning-aware planning.
- Additional supported platforms, including a mobile/PWA companion.
- Optional future integrations and capture sources.
- Commercial distribution, subscription packaging and hosted services, subject
  to product, provider and licensing readiness.

## Out of current scope

- Kitchen Codex Cloud or cloud synchronization.
- A public multi-user hosted service.
- Released mobile applications.
- Unlimited or free AI usage.
- Community ratings or fabricated aggregate data.
- Automatic paid image or AI operations.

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
