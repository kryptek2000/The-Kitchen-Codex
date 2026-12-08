# The Kitchen Codex — Engineering Guide

**Current working guide.** This file explains how to work safely on The Kitchen
Codex today. It is not a release history; use [CHANGELOG.md](CHANGELOG.md),
GitHub Releases and the [documentation index](docs/README.md) for historical
records.

## Product identity

The Kitchen Codex is a **premium, standalone, local-first recipe management and
intelligent cooking application**.

> **The beauty of a luxury digital cookbook. The power of an intelligent modern
> kitchen.**

> **The recipes you love deserve a home.**

Product nonnegotiables:

- The Kitchen Codex is a standalone product. **Obsidian is optional**, not a
  requirement or parent product.
- **My Recipe Vault** is the unified home for recipes, whether newly created,
  imported, or opened from an existing Markdown folder.
- New users do not need an existing recipe folder or an Obsidian installation.
- Native desktop storage uses a real local filesystem Vault.
- Signature Nine provides the built-in starter collection; starter recipes are
  read-only until the user explicitly saves a personal copy.
- SHISO is the culinary intelligence connecting TKC's features. Current Chat
  and Create surfaces are development history; the approved ACI-02 direction
  is one continuous conversation with no separate Create mode or Create button
  in SHISO Chat. Preserve all existing creation capabilities and manual Vault
  New Recipe Note. Do not start ACI-02 before ACI-01 acceptance.
- Basic Nutrition is deterministic and local. Advanced Nutrition is an
  AI-assisted development capability; neither may fabricate nutrition facts.
- Users own their recipes and data. Cloud synchronization is not part of the
  current launch scope.
- No existing product functionality may be removed merely to simplify the
  repository or documentation.

Always distinguish **published release**, **current `main` development**,
**owner-accepted native builds**, and **future direction**. Do not invent
shipping claims.

## Repository architecture

| Area | Responsibility |
|---|---|
| `src/App.tsx` | Browser composition root, navigation shell, Vault/session coordination, nutrition/image owners, SHISO port registration |
| `src/application/` | Platform-neutral application orchestration, adapters, write coordination, conversation/nutrition services |
| `src/core/` | Domain contracts, canonical schema, deterministic nutrition, SHISO protocols, Vault session authority |
| `src/components/`, `src/application-ui/` | Presentation and feature UI |
| `src/platform/` | Browser/Obsidian/native platform adapters |
| `server/` | Express API, security middleware, provider infrastructure, SHISO turn endpoint, nutrition routes |
| `desktop/` | Thin Electron shell, secure preload, native Vault helper, ChatGPT subscription bridge |
| `plugin/` | Obsidian plugin shell/build surface |
| `tests/` | Vitest suites: unit, integration, security, desktop |
| `docs/` | Architecture, status records, verification and historical phase documents |

Key boundaries:

- Obsidian Markdown is the canonical recipe representation.
- The canonical schema boundary lives in `src/schema/recipeValidator.ts` and the
  Markdown load/save path in `src/utils/markdownParser.ts`.
- AI models interpret and propose. Application code validates authorization,
  deterministic calculations, Vault membership, and persistence.
- The server never grants a model direct filesystem, Vault, or nutrition-write
  authority.

## Native desktop and local Vault

The Electron shell is intentionally thin. It starts the existing production
Node/Express bundle on a loopback port and loads the existing React UI.

- BrowserWindow: `sandbox: true`, `contextIsolation: true`,
  `nodeIntegration: false`, `webSecurity: true`.
- The preload exposes a narrow contextBridge API; the renderer receives no
  Node, `fs`, child-process, or shell access.
- Native Vault operations are descriptor-relative and anchored to the accepted
  Vault root inode. Path-based or symlink-following fallbacks are forbidden.
- The native helper is built from `desktop/native/tkc_vault.cc` and exposed only
  through `desktop/vaultFs.cjs`.
- Managed Vault location: `<Documents>/The Kitchen Codex/My Recipe Vault`
  (isolated testing may override the documents root explicitly).
- Existing Vault writes use the shared recipe write coordination and canonical
  serialization path. Do not bypass them.
- Existing user Vaults are never automatically migrated or seeded. A managed
  Vault may be initialized on the user's first explicit save, at which point the
  Signature Nine starter copies may be seeded once into that managed location.
- No cloud sync, remote privileged content, or automatic modification of an
  existing personal Vault.

## Canonical schema and recipe import

- Canonical Schema v1 is the persistence contract. Recipe load/save goes through
  `src/utils/markdownParser.ts` and `src/schema/recipeValidator.ts`.
- Preserve the canonical boundary; do not add parallel Markdown parsers or a
  second fraction/quantity implementation.
- Recipe import is zero-fabrication: never invent servings, prep/cook/total
  time, calories, ingredients, instructions, or images when the source lacks
  them.
- Imported/generated drafts remain reviewable and are not written until the user
  explicitly saves.
- Missing evidence stays missing; absence is preferred over plausible-looking
  invented data.

### Native helper prerequisites

`bun run build:desktop:native` requires:

- a C++17 compiler (`g++` by default, or `CXX`);
- Node N-API headers containing `node_api.h` (set `TKC_NODE_HEADERS` if needed);
- Linux headers containing `openat2.h` (typically `linux-libc-dev` or the
  distribution equivalent).

The resulting `.node` binary is a generated platform artifact and must not be
committed.

## SHISO architecture

SHISO is the intelligent culinary companion, not a second storage or
calculation authority.

**Mandatory owner direction (December 7, 2026): take the gloves off SHISO.**
Read [SHISO Intelligence-First Game Plan](docs/SHISO-Intelligence-First-Gameplan.md)
the [Master Culinary Companion Blueprint](docs/SHISO-Master-Culinary-Companion-Blueprint.md),
and [ROADMAP.md](ROADMAP.md) before any SHISO assignment. Guard the data, not
the intelligence: model-led reasoning, research, expressive authorized edits
and autonomous task completion; application-owned validation and execution.
Avoid ingredient-specific patches, expansive lexical semantic guards,
unnecessary conversational gates and redundant confirmation prompts. Preserve
all existing entitlement, pricing, authorization and security contracts.

- One chef, one trusted executor. Ordinary culinary questions can be answered
  from model knowledge; application facts and actions require evidence.
- ACI-02 follows ACI-01 acceptance: 02A baseline, 02B culinary core and
  knowledge-authority experiments, 02C unified conversation, 02D capabilities
  and provider foundation. Do not defer foundational intelligence to ACI-03.
- Use model-led progressive discovery, compact operational modules, existing
  domain owners and local context. No new agent swarm, orchestration framework,
  vector database or cloud memory absent demonstrated need and owner approval.
- Evaluate culinary judgment, sensory guidance, creativity and useful task
  completion; keep safety and execution hard gates separate from prose quality.
  Optimize for time at the table, not time in the app.

- **Chat** handles contextual conversation, recipe/nutrition questions, and
  authorized tool workflows.
- **Create** currently produces editable drafts in a separate mode; ACI-02
  will unify the experience without removing the underlying capabilities.
- Conversation state is device-local and bounded. It does not write to the
  Recipe Vault without an explicit, current, user-authorized Save.
- SHISO tools consume application-owned ports. Optional ports fail closed; they
  are not a generic service container or unrestricted plugin system.
- The model interprets intent, researches, plans, chooses tools and proposes
  expressive changes within the user's authorized scope. Application code owns
  recipe identity, candidate membership, deterministic calculation, nutrition
  provenance, image authorization, and persistence.
- Report actual operation receipts per recipe, revision and mutation, including
  per-item partial results and failures. No-op is not persistence; require
  canonical write/readback for save claims. Formatting must preserve meaning
  by construction; use explicitly authorized substantive editing for changes
  that cannot be proven formatting-only.
- Preserve the distinction between working-copy changes and saved Vault state.

See [Shiso-Architecture-and-Roadmap.md](docs/Shiso-Architecture-and-Roadmap.md)
and [Shiso-Acceptance-Status.md](docs/Shiso-Acceptance-Status.md), noting their
historical status preambles.

## Nutrition authority and provenance

**Basic Nutrition**

- Deterministic, local, AI-free calculation from the pinned USDA catalog.
- Owned by `src/application/catalogBasicNutrition.ts` with the public facade in
  `src/application/basicNutrition.ts`.
- Preserves known/unknown/partial coverage and disclosed quantity assumptions.
- No AI/provider dependency and no automatic persistence.

**Advanced Nutrition**

- Development capability on current `main`; not part of published v0.9.0.
- Phase 4 owns authenticated USDA review/session state.
- Phase 5 owns Apply authorization and stale-binding checks.
- Default persistence is manual: the user reviews and explicitly applies/saves
  an authorized result.
- A user may opt into scoped, revocable, nutrition-only standing authorization.
  Eligible analyzed nutrition for the active Vault can then be applied and saved
  through the canonical write path. The grant is bound to the active Vault and
  recipe identity, requires a valid applied review, and remains subject to
  conflict/stale checks, unresolved-choice blocking, revocation, and an explicit
  do-not-save override.
- Standing nutrition authorization never grants unrestricted recipe edits,
  image writes, or unrelated saves; those keep their own authorization contracts.
- Phase 5C is read-only saved-report presentation.
- Never invent food identities, grams, nutrient totals, coverage, or
  provenance. Missing evidence stays missing.

Do not merge Basic and Advanced authorities, and do not replace the deterministic
engine with model-generated numbers.

## Provider authentication and persistence

- Provider credentials and capability truth are server-owned. Never expose a
  provider key to the renderer, logs, settings, Vault, or SHISO.
- BYOK credentials are provider-scoped. `openrouter` ≠ `openrouter-image`,
  `gemini` ≠ `gemini-image`; never alias or substitute across providers.
- Desktop BYOK persistence is encrypted at rest with AES-256-GCM. The Electron
  main process holds the OS-keyring-protected key; the server child receives it
  only long enough to configure the store, then removes it from its environment.
  If secure storage is unavailable, credentials remain session-only. There is no
  plaintext fallback.
- The ChatGPT subscription integration is native-only, experimental, disabled by
  default, and subject to the licensing/commercial gates in
  [CHATGPT-SUBSCRIPTION.md](docs/CHATGPT-SUBSCRIPTION.md). During operation,
  access/refresh/ID tokens are handled in Electron main-process memory and never
  enter the renderer, logs, or Vault. The complete account state — including
  access, refresh and ID tokens when present — is also persisted as a versioned
  encrypted envelope under `userData/chatgpt-subscription/session.bin` using
  Electron `safeStorage`. Startup restores the account when secure storage is
  available; eligible expired access tokens can refresh, and rotation is
  persisted. Disconnect clears local credentials. If secure storage is
  unavailable, offers only Linux `basic_text`, or cannot decrypt/validate the
  envelope, the native ChatGPT connection fails closed: it does not fall back to
  memory-only or plaintext operation. This is separate from the BYOK store,
  whose session-only fallback applies when secure storage is unavailable.
- Provider/model execution is fail-closed on missing, revoked, expired, or
  mismatched credentials. Paid or variable image generation and other
  operations that use the pricing-confirmation contract require truthful pricing
  disclosure and explicit confirmation; one confirmation permits one provider
  call, with no silent retries or provider/model fallback. Text routes have their
  own route-specific pricing and fallback rules; do not apply the image
  confirmation contract to operations that do not use it.

## Security invariants

Do not weaken any of the following:

- **Runtime authority:** explicit `TKC_RUNTIME_MODE` is validated before native
  inference; public/hosted/non-loopback classification cannot degrade to native
  or local policy. Contradictory desktop/public configurations fail startup.
- **Desktop session authentication:** the Electron-issued HttpOnly
  `tkc_desktop_session` cookie protects `/api` routes except `/api/health`.
- **Public endpoint authentication:** privileged AI, voice, image-generation and
  image-relay endpoints in a public deployment require `AI_ENDPOINT_TOKEN`;
  missing configuration fails closed with 503 and invalid bearer credentials
  with 401. Session-key and image-session routes keep their independent
  fail-closed deployment guards.
- **Host/Origin/Fetch Metadata:** supplemental DNS-rebinding and CSRF defenses;
  they are not authentication.
- **SSRF:** `server/ssrfGuard.ts` performs DNS resolution, private/metadata/
  transition-address blocking, socket pinning, redirect-hop revalidation,
  content-type checks, timeouts and byte limits. Never add a path that resolves
  the hostname a second time or follows a path-based shortcut.
- **CSP:** production `script-src 'self'`; inline style allowance is separate.
  Do not reintroduce script `unsafe-inline`.
- **Rate limiting:** process-wide and endpoint-specific limits. Forwarded
  client identity is trusted only when `TRUST_PROXY` is an explicit positive hop
  count; every request must traverse exactly that many trusted proxies, the
  outermost proxy must overwrite client-supplied forwarding headers, and a
  directly reachable server invalidates the hop-count assumption.
- **Entitlement:** the server-owned nutrition product-access authority is
  composed once; request data cannot select entitlement.
- **Electron:** keep sandboxing, context isolation, exact-origin IPC checks and
  the narrow preload surface.
- **Vault writes:** canonical serialization, session authority, leases,
  collision checks and readback verification are mandatory.
- **Paid operations:** no automatic paid image/AI request. Preserve explicit
  confirmation and truthful pricing.
- **Secrets:** never print, commit, log or echo credentials, tokens, private
  conversations, personal recipes or Vault contents.

## Package manager and development commands

Bun is canonical (`bun.lock`). Do not add a competing lockfile. CI uses
`bun install --frozen-lockfile`.

```bash
bun install --frozen-lockfile
bun run dev                 # tsx server.ts; Vite middleware on port 3000
bun run lint                # tsc --noEmit (the typecheck)
bun run test                # full Vitest run
bun run build               # client + bundled production server
bun run start               # node dist/server.cjs (after build)
bun run build:desktop:native
bun run desktop:package
```

Useful focused commands:

```bash
bun run test:focus:shiso
bun run test:focus:nutrition
bun run test:focus:providers
bun run test:focus:images
bun run test:focus:vault
bun x tsx scripts/security_verification.ts   # server must be running
bun run test:prod                            # server must be running
node scripts/ci/test-plan.mjs --check
```

See [Focused-Verification.md](docs/Focused-Verification.md) for the recommended
sequence and CI group commands. Do not add retries, skip tests, raise timeouts,
or change sharding merely to pass a local run.

## Independent audit and engineering workflow

Current responsibilities:

- **GPT-6.2** — Principal Architect.
- **Assigned implementation agent** — Implementation Engineer (model may vary).
- **Luna** — Independent Auditor.
- **Product Owner** — final product and release authority.

Rules:

- Implementation and targeted verification happen in an isolated worktree.
- Independent audit is mandatory for accepted implementation slices. Use the
  designated separate Luna session, not an implementer subagent named Luna.
- Freeze the candidate and fingerprints after verification; no concurrent
  writers after handoff. Share physical changed-path, per-file manifest and
  diff artifacts with reproducible commands. Pin LC_ALL=C, the baseline,
  Git diff algorithm/configuration and a/b prefixes; compare file hashes and
  patch bytes before diagnosing drift. Reconcile identity before behavioral
  audit or integration.
- Use focused contract probes and real-provider product acceptance as well as
  required hosted CI. Do not equate test counts with culinary competence or
  reopen passed areas without evidence of material regression.
- One active milestone; do not send further work while owner acceptance is in
  progress.
- Routine verification and targeted corrections inside approved scope may
  proceed without reopening scope authorization.
- New development scope, feature removal, commits, pushes, merges, canonical
  installations, releases and deployments remain owner-controlled.
- Do not modify the canonical native installation or personal Vault during
  feature work.
- Use synthetic credentials, disposable profiles and fixture Vaults. No real
  paid-provider requests during tests.

## Git and integration workflow

1. Start from the verified merged `main` baseline in an isolated worktree.
2. Keep the change scoped to the approved assignment; no unrelated cleanup.
3. Stage exact files; exclude generated artifacts, packages, local databases and
   secrets.
4. Verify `git diff --check`, source identity and the reviewable diff.
5. Use a descriptive commit and PR; include verification evidence and known
   limitations.
6. Wait for all required CI checks and the approved integration checkpoint.
7. Merge only with explicit Product Owner merge authorization. Architect scope
   approval, green CI, and independent audit approval are prerequisites, not a
   substitute for that authorization.
8. Do not delete branches, rewrite history, publish releases, change repository
   settings, or rebuild/install the canonical native app without separate
   authorization.

## Documentation navigation

- [README](README.md) — product introduction and setup.
- [ROADMAP](ROADMAP.md) — capability-oriented direction, not release promises.
- [Documentation index](docs/README.md) — authoritative current docs and
  historical records.
- [Focused verification](docs/Focused-Verification.md) — development commands.
- [SECURITY](SECURITY.md) — private vulnerability reporting.
- [CHANGELOG](CHANGELOG.md) — published history and unreleased work.
- [Desktop foundation](docs/architecture/ADR-2026-11-14-desktop-foundation.md).
- [Advanced Nutrition architecture](docs/Advanced-Nutrition-Architecture.md).
- [SHISO roadmap](docs/Shiso-Architecture-and-Roadmap.md) and
  [acceptance status](docs/Shiso-Acceptance-Status.md).
- [ChatGPT subscription](docs/CHATGPT-SUBSCRIPTION.md).
- [Archived pre-GH-1 agent guide](docs/archive/AGENTS-2026-11-30.md) — do not
  follow; preserved for history.

## Current release truth

- **Published release:** v0.9.0. See [CHANGELOG.md](CHANGELOG.md) and the
  GitHub Releases page.
- **Current `main`:** ahead of v0.9.0; includes the Signature Edition design
  program, SHISO Chat/Create, native Electron work, Advanced Nutrition
  development and SEC-1 security hardening.
- **Native Linux:** owner-accepted development builds exist. No public desktop
  installer or download is currently offered.
- **Next flagship release objective:** The Kitchen Codex **v1.0.0 — Signature
  Edition** is the owner-approved target. It is planned, not released; no date is
  promised.
- **Future/conditional:** public distribution, mobile/PWA, cloud sync and
  commercial subscriptions are not currently available. Do not describe them as
  shipped.

When in doubt, verify against the current source, tests and the approved
release/status records. Do not treat historical phase documents as current
shipping checklists.
