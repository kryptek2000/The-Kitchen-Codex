# Changelog

All notable changes to **The Kitchen Codex** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

Development after the published v0.9.0 release. This section describes verified
changes on current `main`; it is not a new release claim.

### Added

- Signature Edition design program across the Vault, recipe detail, cooking and
  settings surfaces: Botanical Precision palettes, editorial typography, and the
  Signature Nine starter collection.
- SHISO Chat and Create surfaces, bounded conversation persistence, recipe and
  nutrition tool handoffs, explicit save authorization for recipe/image changes,
  and native ChatGPT-plan text AI where configured.
- Native Electron desktop foundation with a thin secure shell, context-isolated
  preload, descriptor-relative native Vault helper, managed My Recipe Vault
  location, and owner-accepted Linux development builds.
- Encrypted-at-rest desktop **BYOK** provider credential persistence using an
  OS-keyring-protected key, with session-only fallback when secure storage is
  unavailable.
- Native **ChatGPT subscription** connection with encrypted `safeStorage`
  account state (access/refresh/ID tokens when present), restart restoration,
  eligible access-token refresh with persisted rotation, local clear on
  disconnect, and fail-closed behavior when secure storage is unavailable,
  limited to `basic_text`, corrupt, or undecryptable. This path does not fall
  back to memory-only or plaintext credentials.
- Advanced Nutrition development path: authenticated USDA source review,
  deterministic calculation, default manual Apply/Save, optional scoped and
  revocable standing nutrition authorization, and saved-report presentation. Not
  included in the published v0.9.0 release.
- Focused development verification commands for SHISO conversation, nutrition
  review/Apply, provider credentials, image persistence and native Vault.
- Feature-request issue template and current documentation index.

### Changed

- Repository identity and documentation now present The Kitchen Codex as a
  standalone, local-first product; Obsidian is an optional integration.
- `AGENTS.md` is a concise current engineering guide. The pre-GH-1 guide is
  preserved under `docs/archive/`.
- Added capability-oriented `ROADMAP.md`, current screenshot set, social-preview
  asset and proposed GitHub metadata.
- Recorded the Product Owner-approved next flagship release objective, **The
  Kitchen Codex v1.0.0 — Signature Edition**, as planned and not released.
- ARC-1A clarified dependency direction by extracting neutral Kitchen query
  semantics and Basic Nutrition contracts while preserving public exports and
  calculation behavior.

### Security

- SEC-1 runtime authority classification with explicit public/local/native
  handling, contradictory-configuration rejection, Host/Origin/Fetch Metadata
  defenses and fail-closed public endpoint authentication.
- Strict production `script-src 'self'` CSP.
- IPv6 SSRF hardening for local-use NAT64, Teredo and IPv4-compatible forms, with
  DNS pinning and redirect revalidation preserved.
- Authenticated image relay, public legacy proxy disablement, and removal of the
  unused `X-Final-URL` response header.
- Trusted-proxy configuration now accepts only an explicit positive hop count;
  unsafe or ambiguous values fail startup with diagnostics.
- Repository-specific private vulnerability reporting guidance in `SECURITY.md`.

### Documentation

- Modernized README, contributor guide, issue/PR templates, roadmap and
  documentation index.
- Recorded the Linux native-helper prerequisites and clarified SHISO focused
  verification as App-level conversation persistence and reload, not an on-disk
  integrity claim.
- Added historical status preambles to large SHISO and Advanced Nutrition
  records instead of rewriting their evidence.

### Known limitations

- v0.9.0 remains the latest published release; current SHISO, Signature Edition
  and Advanced Nutrition development is newer.
- No public desktop installer, mobile app, cloud sync, hosted subscription or
  unlimited AI usage is offered.
- Advanced Nutrition remains a development capability and is not in v0.9.0.
- Public browser AI/image use requires a bearer-token-capable client; the current
  browser client does not attach `AI_ENDPOINT_TOKEN`, so those calls fail closed.
- ChatGPT-plan usage remains subject to provider, licensing and commercial
  readiness gates.

## [0.9.0] - 2026-09-14

### 🍳 Verified-Free Recipe Generation

- Separate structured-text and recipe-generation capability verification: a
  model must be verified for the recipe-generation task, not merely for text.
- Current verified-free OpenRouter recipe models can generate editable recipe
  drafts.
- Verified dynamic generation is single-attempt and terminal — no silent
  paid/provider fallback, no model fallback, and no retries.
- Credentials and capability authorization fail closed on replacement,
  revocation, expiry, source mismatch, or catalog changes.
- Generated recipes remain unsaved drafts until an explicit Save.

### 🥗 Nutrition Safety Repair

- Removed fabricated algorithmic nutrition authority.
- Automatic application/saving of untrusted machine nutrition is disabled.
- Existing manual and legacy nutrition remains readable, editable, scalable,
  and round-trip safe.
- Advanced Nutrition and a trusted future nutrition engine remain deferred.

### 🖼️ Licensed Representative Recipe Images

- Explicit Openverse / Wikimedia Commons search.
- Closed reusable-license allowlist: CC0, Public Domain, CC BY, and CC BY-SA.
- Attribution and provenance preserved.
- App-local protected thumbnails; no browser hotlinking.
- Representative images may resemble the recipe but are not guaranteed to
  depict the exact dish.
- Asset creation is deferred until explicit recipe Save.

### ✨ Explicit AI Recipe Image Generation

- Licensed Search remains the free default.
- AI generation is deliberate and never automatic.
- Exact provider/model and truthful pricing classification are disclosed.
- Paid or variable generation requires confirmation each time.
- One confirmation permits one provider call, with no retries and no
  provider/model fallback.
- Preview remains transient until `Use This Image` and recipe Save.
- Collision-safe Asset creation, transaction-owned rollback, provenance
  separation, capacity reservations, and requester-bound previews.
- Browser and Obsidian binary preview transport use authenticated app-local
  requests.

### ✅ Live Acceptance

- Generated a biscuit image with OpenRouter Image using
  `google/gemini-2.5-flash-image`; disclosed cost was approximately $0.03.
- The image required explicit acceptance (`Use This Image`) and recipe Save,
  persisted into the vault `Assets/` folder, and loaded after reopening.
- No automatic generation occurred.

### ⚠️ Known Limitations

- AI image pricing may be paid or variable and depends on the selected provider
  account.
- A configured image-provider API key is required for AI generation; licensed
  search does not require one.
- `AI_ENDPOINT_TOKEN`-protected browser/plugin deployments do not yet have a
  repository-owned secure Unlock/bootstrap token source and remain
  unsupported/fail-closed.
- Browser File System Access collision protection covers concurrent
  transactions within the active application realm; it does not claim universal
  cross-tab/process atomicity.
- Representative images are licensed matches, not guaranteed exact depictions.
- Advanced Nutrition is not included in v0.9.0.

### 🧪 Testing & Verification

- 2791/2791 Vitest tests across 171 files; 428/428 security tests across 29
  files.
- TypeScript typecheck, production build and plugin build clean;
  `git diff --check` clean.

### ⬆️ Upgrade Notes

- No manual migration is required. Existing recipes, nutrition and
  representative-image provenance remain valid and round-trip safe.
- AI image generation requires a configured image-provider key; Licensed Search
  remains free and available without one.
- Nothing is written to the vault `Assets/` folder until an explicit recipe Save,
  and no image is generated automatically.

## [0.8.0] - 2026-09-12

### 🔐 Session-Only BYOK (Text + Image)

- Session-only Bring-Your-Own-Key for Text AI and Image AI: a provider API key
  can be entered and is retained ONLY in server process memory, expires
  automatically, is revocable, and is never persisted to the browser, vault, or
  settings.
- Exact provider-scoped credential isolation is preserved: `openrouter` ≠
  `openrouter-image` and `gemini` ≠ `gemini-image`. Credentials are never
  aliased, migrated, or silently substituted across providers.
- Session credentials are validated only by an explicit Test Connection; no
  paid provider call is made merely by saving or selecting a credential.

### 🎛️ Simplified AI Settings UX

- The AI Settings surface is now two compact cards (Text AI / Image AI) with
  provider, model, credential source, session-key controls, and a stable
  footer; Advanced / Server Diagnostics remains available and collapsed by
  default.
- Friendly, non-secret provider/model names and truthful credential-source
  labels replace the previous technical wall.

### 🌐 Dynamic OpenRouter Model Catalog

- Server-owned, cached, fail-safe OpenRouter catalog discovery (fixed trusted
  endpoint, bounded timeout/body, no redirects, no API key required) normalized
  into a secret-free Kitchen Codex catalog.
- Free-first, cost-aware classification: **Free / Budget / Paid / Variable**,
  derived from normalized per-token pricing — free is proven by zero cost, never
  by a display name.
- Searchable model picker (by display name and model id) with capability
  badges; discovered-but-unverified models are shown informationally only.

### 💸 Cost-Aware Spend Protection

- FREE → PAID protection: a model acknowledged FREE that the current trusted
  catalog reports as non-free is blocked with a bounded
  `MODEL_PRICING_CHANGED` error on both text and image surfaces; the user must
  explicitly re-select. No automatic model/provider switch and no silent charge.
- Stale-pricing fail-closed: if FREE pricing can no longer be verified (stale or
  failed refresh), execution is blocked with `MODEL_PRICING_UNVERIFIED`.
- Conservative pricing classification rejects non-zero, negative, malformed,
  NaN/Infinity, object/override, or unknown price-bearing fields as FREE.
- Text pricing blocks surface through the shared route guard on every text AI
  route with zero provider calls.

### 🧭 Safe Server-Owned Validation

- Only server-verified strict-structured text models and transport-allowlisted
  image models are executable; arbitrary client-supplied model IDs fail closed.
- Dynamic OpenRouter models that are discovered but not yet verified for the
  strict structured-output runtime are informational only and are NOT
  executable. Dynamic image-output models are likewise discovery-only unless
  explicitly verified for the current image transport.
- External metadata is bounded (model count, id/name length, parameter and
  modality list caps) and duplicate/conflicting model ids are rejected.

### 🍳 Ask My Kitchen

- Generic ingredient matching: generic queries such as "chicken" now match
  normalized variants ("chicken breast", "rotisserie chicken") while remaining
  whole-token safe ("chickpea" does not match). Exact canonical identity is
  unchanged for every other consumer.

### 🖼️ Image Generation

- OpenRouter image generation live-smoke verified through the explicit,
  session-key-aware image path.
- Image preview remains explicit-save only: no automatic image generation on
  any save/scan/render/resolve surface. No free image-generation model is
  advertised (free image-provider support is planned separately).

### 🧪 Testing

- 2220 / 2220 Vitest tests across 135 files; 269 / 269 security tests across
  18 files; typecheck, production build, and plugin build clean.

### ⚠️ Known Limitation

- Discovered dynamic OpenRouter models and dynamic image-output models are not
  automatically executable. Not every discovered free model is currently usable,
  and there is currently no free image-generation model.

### ⬆️ Upgrade Notes

- No manual migration is required. Existing provider/model selections remain
  valid while present in the current catalog; a disappeared or invalid selection
  fails closed rather than switching provider/model silently.
- To use a session key, open AI Settings, choose **Use my API key**, save the key,
  then optionally run **Test Connection**.

## [0.7.0] - 2026-09-09

### 🧑‍🍳 Create for Me

- Added a guided recipe-creation assistant with canonical vault-integrity
  hardening: recipe/vault stale-conflict protection (content-hash and
  vault-session mismatch detection), save lock-key normalization across
  recipe-path and vault-relative forms, and liveness-guarded Save (an open
  window can never commit behind an expired session).
- Explicit user acceptance + create-in-vault flow with no automatic writes.

### 🖼️ Vault Intelligence Image Recovery

- Missing/broken-image detection for recipe findings via a syntax-only,
  read-only local check (no remote probing).
- Explicit Gemini image generation with an AI preview before any save, and
  Save / Regenerate / Cancel controls in the recovery UI.
- Canonical vault-safe image save: collision-safe `Assets/` paths
  (`Title.png`, `Title (n).png`), generated-image provenance metadata in the
  frontmatter, and recipe/vault-change conflict protection.
- No silent replacement of valid images and no automatic image generation on
  any save/scan/render/resolve surface.

### 📡 Provider / Error Resilience (groundwork)

- Introduced an `ImageProvider` abstraction (`server/ai/imageProvider.ts`) with
  a Gemini image provider (`server/ai/geminiImageProvider.ts`).
- Exact provider failure taxonomy preserved end to end: quota / rate-limit /
  timeout / unavailable / blocked / no-image / auth each map to their own
  bounded HTTP code + message; no collapse into a generic outage.
- Transient preview-token store (`server/imagePreviewStore.ts`), rate-limited
  generate/preview endpoints, and a pre-decode base64 memory guard that rejects
  oversized payloads before any allocation.

### 🛡️ Security & Integrity

- Server-side keys only; no prompt / key / base64 content ever reaches logs or
  clients (scanned in the failure-taxonomy suite).
- SSRF guard, WAF (402/403/429) handling, and canonical-Markdown-as-source
  invariants preserved.
- New security wiring tests cover the image generate/preview routes and rate
  limiters.

### 🧪 Testing & Verification

- 1583/1583 Vitest tests across 103 files; 98/98 security tests across 8 files.
- TypeScript typecheck clean; browser and plugin builds clean;
  `git diff --check` clean; 0 blocking / 0 important findings.

### ⚠️ Known Limitations

- Browser `AI_ENDPOINT_TOKEN` compatibility remained a documented app-wide
  limitation for public-host-deployed browser previews.
- Gemini image generation could be quota/rate limited by the provider account;
  availability was provider-dependent and not guaranteed.

## [0.6.0] - 2026-09-06

### 🧩 AI Provider Abstraction

- Introduced a provider-neutral AI abstraction (`server/ai/*`): a minimal
  `AiProvider` contract (id, name, capabilities, availability, `generate`,
  `generateStructured`, optional `searchWeb`) plus a registry.
- Migrated every live AI consumer (interpret, rank, discover, metadata recovery,
  nutrition, Grab Recipe) through the provider abstraction with explicit models.
- Isolated Gemini SDK coupling to infrastructure (`server/geminiClient.ts` and
  `server/ai/geminiProvider.ts`); no application-level direct-Gemini consumer
  remains.
- Added schema fidelity to the adapter: `description` hints and an `integer` type
  (Grab Recipe `servings`/`stepNumber`).

### 🛡️ Security, Trust & Diagnostics

- Every AI consumer now logs failed model attempts through the shared, redacted
  `logModelAttempt`/`extractProviderError` helper (no raw `err.message`, no
  secrets); no raw provider errors reach clients.
- Preserved all trust invariants: deterministic vault-membership authority,
  source-policy, trusted-recipe-ID allowlists, SSRF/DNS/redirect protections, and
  preview/save boundaries.

### 🧹 Legacy Cleanup

- Removed the dead legacy answer path: `server/kitchenAnswer.ts`, the orphaned
  `POST /api/kitchen/answer` route, its rate limiter, and its dedicated security
  tests. Removed the dead `buildAnswerRequest`/`isAnswerResponse` UI helpers.
- Retained the shared deterministic `src/utils/kitchenAnswer.ts` types and the
  live client-side `buildGroundedKitchenAnswer`.

### 🥗 Nutrition Hardening

- Coerced AI nutrition values through a finite-safe helper so non-finite numbers
  (`Infinity`, `"Infinity"`, `NaN`) become `0` while finite rounding/clamping is
  unchanged. Provenance remains application-assigned.

### 🧪 Testing & Verification

- 926/926 Vitest tests across 41 files; 84/84 security tests across 8 files.
- TypeScript typecheck clean; production build clean; `git diff --check` clean.
- No client secret exposure; no application-level direct-Gemini consumer remains.

## [0.5.1] - 2026-09-05

### 🔧 Kitchen AI Reliability Hotfix

- **Kitchen AI model fallback resilience**: the Ask My Kitchen AI endpoints
  (interpret, rank, discover) now use dedicated model aliases with a
  primary -> fallback model attempt chain instead of reusing the nutrition model
  config with no fallback.
- **Interpreter recovery**: if the primary Gemini model fails, the interpreter
  tries a fallback model; if every AI model fails it falls back to the
  deterministic KitchenIntent parser, so Ask My Kitchen keeps working rather than
  hard-failing with "interpreter unavailable".
- **Ranking fallback**: if all AI ranking attempts fail, Ask My Kitchen uses the
  deterministic candidate ranking — the local request is never failed.
- **Grounded web discovery fallback**: discovery tries a fallback model before
  reporting unavailable, but only ever accepts provider-grounded URLs (no
  ungrounded/parsed-from-prose URLs). Web discovery still depends on at least one
  configured model supporting Google Search grounding.
- **Safe provider diagnostics**: failed model attempts now produce concise,
  redacted server-side log lines (component, model, error name/status/code/limited
  message) with no secrets, headers, prompts, or vault data.

### 🔒 Trust, Privacy & Security

- No ungrounded web URLs accepted; no AI-defined vault membership.
- No auth weakening; no client-side secret exposure (verified in the built bundle).
- Existing Grab Recipe importer and SSRF/private-IP/redirect/content-type
  protections are unchanged.

### 🧪 Testing & Verification

- **877 / 877 Vitest tests** across **41 test files**.
- TypeScript typecheck (`tsc --noEmit`) clean; production build clean;
  `bun install --frozen-lockfile` clean; `git diff --check` clean.
- No client secret exposure (AI_ENDPOINT_TOKEN / GEMINI_API_KEY not present in the
  browser bundle).

### ⚠️ Known Deployment Note

- `AI_ENDPOINT_TOKEN` browser compatibility remained unresolved and separate from
  this hotfix. Web discovery still required at least one deployed model with
  Google Search grounding support.

---

## [0.5.0] - 2026-09-05

### 🧠 Ask My Kitchen Intelligence

- **Richer semantic intent** (`src/utils/kitchenIntent.ts`): a versioned `KitchenIntent` model describes what the user is asking (find recipes, meal suggestion, similar recipe, ingredient use, browse category, or explicit web discovery) plus soft preferences (effort, mood, style, meal context, dietary, novelty, avoid repetition), with the existing `KitchenQuery` staying authoritative for hard filters.
- **Trusted context & source policy** (`src/utils/kitchenIntentPolicy.ts`): trusted recipe context (current-recipe/compare identities) is resolved solely from the UI — never from the model — and execution readiness plus a pure web-discovery source policy gate the runtime.
- **Interpreter migration** (`src/utils/kitchenQueryInterpreter.ts`): the AI interpreter now produces a sanitized `KitchenIntent`; the conservative deterministic parser remains the resilience fallback, and `aiAttempted`/`aiFailed` keep the reliable 422-vs-503 distinction.
- **Grounded candidate reasoning** (`src/utils/kitchenRanking.ts`): a deterministic builder produces a bounded, compact evidence set for eligible vault recipes; a transparent scorer ranks by supported preference signals (effort/time, meal context, exact tags/ingredients, dish-family repetition) with grounded reasons. Optional AI ranking only re-orders that same trusted candidate-set evidence and degrades deterministically if unavailable.

### 🌐 Explicit Web Discovery & Source Separation

- **Explicit web discovery** (`src/utils/kitchenDiscovery.ts`, `server/kitchenDiscover.ts`): Ask My Kitchen may search the web only when explicitly requested (source `web`) or after a user-triggered escalation from a `vault_then_web` intent. Discovery is query-only and never fetches an arbitrary URL.
- **Provider-grounded URLs only**: result URLs come only from Google-Search grounding metadata — never from model-generated text — so hallucinated URLs cannot survive. A strict sanitizer keeps only http/https, dedupes, strips unknown fields, and caps results (`MAX_WEB_RESULTS`).
- **Strict source separation**: results are rendered under explicit "FROM MY VAULT" and "FROM THE WEB" headings with separate state; web cards are discovery cards, never local recipes, with no favorite/edit/delete/local-metadata controls. Vault-to-web escalation is offer-only (deterministic weak-result threshold, user click required).
- **Web Result → Grab Recipe handoff** (`src/components/AskMyKitchenModal.tsx`, `RecipeGrabberModal.tsx`): a selected web result is handed to the existing Web Recipe Grabber (`sourceUrl` + optional `sourceTitle`), which re-validates the URL through its full hardened pipeline, shows a preview, and requires explicit user confirmation before saving.

### 🔒 Trust, Privacy & Security

- Deterministic code owns local vault membership; the model never invents recipe IDs, never adds candidates, and never decides what is in the vault.
- AI ranking operates only on trusted candidate evidence; ranking failure degrades gracefully and never fails the request.
- No vault dump/raw Markdown/notes/frontmatter is sent to ranking or discovery AI; interpretation sends only the question.
- Discovered URLs are not fetched by Ask My Kitchen and go through the existing hardened importer (SSRF, private/metadata-IP, redirect, content-type protections remain authoritative).
- No auto-import, no silent web escalation, no direct save from Ask My Kitchen — imports always require preview + explicit confirmation.

### 🧪 Testing & Verification

- **851 / 851 Vitest tests passing** across **40 test files**.
- TypeScript typecheck (`tsc --noEmit`) clean; production build clean; `bun install --frozen-lockfile` clean; `git diff --check` clean.
- Release hardening: 0 BLOCKING, 0 IMPORTANT findings.

### ⚠️ Known Non-Blocking Follow-Ups (historical)

- Dedicated ranking/discovery model aliases, simpler URL dedupe, stale grabber
  prefill handling, component/DOM tests for the handoff seam, and display of the
  discovery source title remained follow-ups.
- The legacy `/api/kitchen/answer` utilities remained exported/tested but were no
  longer used by Ask My Kitchen and were later removed in v0.6.0.
- The deterministic parser did not recognize every “search the web for …”
  phrasing; AI interpretation covered it. Meal-suggestion ordering remained only
  as strong as available metadata. Pairing, compare and collection-gap
  intelligence remained future work.

---

## [0.4.1] - 2026-09-04

### 🧭 Ask My Kitchen Reliability

- **Improved deterministic fallback interpretation** (`src/utils/kitchenQueryInterpreter.ts`): possession ("I have chicken and rice") and use/contain ("recipes using eggs", "what recipes contain garlic?") leads are context-sensitive — reference phrases ("recipes like this"), generic non-food nouns ("time", "ideas"), and meta-object nouns ("instructions", "notes", "steps", "photos") are never treated as ingredients.
- **Conversational false positives fixed**: dangling conjunctions ("tomatoes and") are stripped; possession leads never swallow deictic phrases; unsupported dish-family subjects ("salad recipes", "soup recipes") now fail safely instead of silently degrading to a time-only query that would match everything.
- **Compound intent preserved**: "What chicken recipes can I make in under 30 minutes?" keeps BOTH the ingredient and the time bound; "beef recipes under 1 hour" correctly parses hours as 60 minutes and "half an hour" as 30.
- **Distinct failure signalling**: interpretation results now carry `aiAttempted`/`aiFailed`, so a genuine "could not understand" (HTTP 422) is distinguishable from an AI/service failure (HTTP 503). The deterministic parser remains a resilience fallback, not the primary intelligence.
- **Safe fixed error messaging**: the UI maps 422/503/429 to fixed, user-appropriate messages; no raw provider/server error bodies, model IDs, or key/config details are ever surfaced.

### 🍽️ Culinary Similarity Relevance

- **Dish-family-first ranking** (`src/utils/recipeRelationships.ts`): Similar Recipes is now driven by a conservative dish-family ontology (inferred only from trusted title/tag/course metadata) — salads recommend salads; tacos favor tacos/burritos/enchiladas/quesadillas/fajitas.
- **Known-family mismatch gate**: when both recipes have recognized dish families that are neither equal nor related, the pair is excluded — shared cuisine, course, tags, or ingredients can never override a culinary-type mismatch.
- **Related families**: explicit related groups (Tex-Mex, soup/stew/chili, bread/pizza, burger/sandwich, cake/cookie/pie/dessert) recommend one another symmetrically.
- **Ingredient overlap demoted to a bonus/fallback**: raw Jaccard is a capped secondary signal; generic pantry noise (garlic powder, olive oil, kosher salt, …) and generic tags (easy, quick, dinner, …) can no longer establish similarity on their own.
- **One similarity authority**: the same deterministic `findSimilarRecipes` engine powers both the Similar Recipes panel and Ask My Kitchen's `similarToRecipeId` retrieval, with human-readable culinary reasons replacing raw overlap numbers.

### 🧪 Testing & Verification

- **675 / 675 Vitest tests passing** across **34 test files**.
- TypeScript typecheck (`tsc --noEmit`) clean; production build clean.
- Privacy/security invariants preserved: SSRF guard, AI key containment, endpoint auth, rate limiting, security headers; no breaking vault-format changes. No web discovery, no new import paths, no silent writes; AI/model output never controls recipe membership or the trusted similar-recipe identity.

---

## [0.4.0] - 2026-09-04

### 🧭 Ask My Kitchen — Flagship Kitchen Intelligence

- **Deterministic vault-only recipe retrieval** (`src/utils/kitchenSearch.ts`): a question is turned into a structured `KitchenQuery`, then a pure local engine (`searchKitchenRecipes`) is the sole authority on which recipes match — the model never chooses recipes or widens filters.
- **Natural-language query interpretation** (`src/utils/kitchenQueryInterpreter.ts` + `server/kitchenInterpret.ts`): a thin boundary maps questions into query constraints (ingredients include/exclude, tags, cuisines, courses, difficulties, time bounds, rating, favorites) with a conservative deterministic fallback when AI is unavailable.
- **Grounded conversational answer layer** (`src/utils/kitchenAnswer.ts` + `server/kitchenAnswer.ts`): a compact evidence set (retrieved recipes + deterministic reasons) produces grounded, evidence-backed answers with a deterministic fallback; the model never owns final recipe membership, ordering, count, or provenance.
- **Ask My Kitchen UI** (`src/components/AskMyKitchenModal.tsx`): a minimal one-shot question/answer flow wired into the app header, with loading/error/no-match states and clickable recipe navigation.
- **Trusted "similar to this recipe" context**: opened from a Recipe Detail, Ask My Kitchen seeds `similarToRecipeId` only from the trusted current recipe identity — never a model-invented identity.
- **Local recipe-membership authority**: retrieval is authoritative; the answer and UI can only surface recipes from the retrieved set.
- **Compact evidence-only server requests**: only retrieved compact evidence is sent; no vault data, raw Markdown, notes, or unrelated recipes leave the client. Read-only; no web search; no recipe fabrication.
- **Deterministic fallback / no-match behavior**: grounded "I couldn't find a matching recipe in your vault." responses when nothing matches.

### 🧪 Testing & Verification

- **593 / 593 Vitest tests passing** across **33 test files**.
- TypeScript typecheck (`tsc --noEmit`) clean; production build clean.
- GitHub Actions green on commit `d0799b5`.
- Privacy/security invariants preserved: SSRF guard, AI key containment, endpoint auth, rate limiting, security headers; no breaking vault-format changes.

---

## [0.3.1] - 2026-09-03

### 🐛 Fixed

- Recipe Detail Quick Metrics calories now scale correctly when servings change.
- Header calories and RecipeNutritionCard now share the same persisted-nutrition serving-scaling path.
- Nutrition serving denominators continue to respect `nutrition.servings`, preventing double-scaling.
- Changing servings performs no nutrition re-estimation, Gemini/server request, or Markdown write; stored nutrition is not mutated.

### 🧪 Testing & Verification

- **424 / 424 Vitest tests passing** across **27 test files**.
- TypeScript typecheck (`tsc --noEmit`) clean; production build clean.
- GitHub Actions green on hotfix commit `151b311`.

---

## [0.3.0] - 2026-09-02

### 🎯 Trustworthy Data Layer — Nutrition Intelligence

- **Provenance & confidence metadata**: every nutrition block now carries a
  provenance `source` and an application-assigned `confidence`, so AI/offline
  and deterministic results are never confused as nutrition truth.
- **Deterministic measurement normalization**: a dependency-free, exact mass /
  volume / count / unknown measurement layer (`src/utils/measurements.ts`) —
  only mathematically valid conversions, no invented ingredient densities.
- **Curated local food reference**: an explicit, deeply-frozen,
  representative-per-100g reference for a curated set of foods
  (`src/data/foodReference.ts`), with densities and count weights each carrying
  a confidence and note. Unknown foods stay unknown rather than being guessed.
- **Deterministic food-aware nutrition estimation**: a pure engine computes
  whole-recipe nutrition from the curated reference when coverage is fully
  resolvable; it is selected only when *every* measurable ingredient resolves,
  otherwise the existing AI → offline cascade runs unchanged (zero-fabrication
  preserved).
- **Deterministic nutrition cache**: a bounded, in-memory LRU cache memoizes an
  eligible deterministic whole-recipe result keyed only on nutrition-relevant
  inputs (never on the requested serving count). A cache hit is a performance
  optimization only — it is non-authoritative, preserves `source = database` and
  confidence, never caches a partial/heuristic result, and is immutable.
- **Serving invariance**: requested serving display count never changes the
  cached deterministic total; per-serving arithmetic stays in the existing
  `nutritionForServings` contract.

### 🔗 Recipe Relationships

- **Ingredient relationship index**: a pure, deterministic derived-data layer
  (`src/utils/recipeRelationships.ts`) exposing ingredient → recipes, recipe →
  ingredient profile, shared ingredients, and a transparent Jaccard similarity
  score. No AI, no embeddings, no TF-IDF — an auditable foundation only.
- **Recipes Using This Ingredient**: tap any ingredient on a recipe to see the
  other recipes that use the same exact ingredient identity.
- **Similar Recipes**: a compact panel ranks recipes by shared-ingredient
  similarity (score descending, deterministic tie-break), excluding the current
  recipe and zero-overlap results.
- **Conservative, exact ingredient identity**: no substring/fuzzy matching, so
  `egg` never matches `eggplant`, `butter` ≠ `peanut butter`, `cream` ≠ `cream
  cheese`, `garlic` ≠ `garlic powder`, `chicken breast` ≠ `chicken thigh`,
  `all-purpose flour` ≠ `almond flour`.
- **Wikilink target authority**: a wikilink's identity derives from its TARGET
  (so `[[Chicken Breast|chicken]]` ≠ `[[Chicken Thigh|chicken]]`); alias/display
  text is preserved for display only.
- **No auto-generated ingredient wikilinks**: relationship derivation never
  creates, edits, or rewrites wikilinks, aliases, ingredient text, or Markdown.
  All relationship queries are local (no network / no AI).

### 🧪 Testing & Verification

- **415 / 415 Vitest tests passing** across **27 test files** (`100% green`).
- TypeScript typecheck (`tsc --noEmit`) clean; production build clean.
- Relationship layer and UI verified (index lifecycle, similar-recipe selection,
  ingredient lookup incl. false-positive and wikilink-target-authority cases,
  immutability, local/no-AI behavior).

### ⚠️ Known Limitations

- The **offline culinary heuristic** fallback still emits estimated numbers with
  `source = offline_heuristic` and `confidence = low`; it is clearly labelled and
  is never cached as a deterministic result. Deterministic (`database`) output is
  only produced when every measurable ingredient is fully resolvable.
- Descriptor/size and singular/plural ingredient variants are intentionally kept
  distinct (e.g. `large eggs` vs `eggs`) to favour safety over recall.
- No semantic search, embeddings, full knowledge-graph, USDA database API
  integration, browser E2E suite, Ask My Kitchen, smart meal planning, or smart
  shopping aggregation yet — those remain future milestones.

---

## [0.2.7] - 2026-09-01

### 🧹 Consolidation & Reliability
- **Single-source release version**: runtime version now lives only in
  `src/appVersion.ts`, shared by the client and `/api/health`. Added
  `scripts/bump_version.ts` and removed the `VITE_APP_VERSION` build override
  that could silently pin an old release.
- **Shared Gemini client**: extracted the duplicated bootstrap/key-rotation logic
  into `server/geminiClient.ts` (used by nutrition, metadata recovery, grabber).
- **Centralized error handling**: added `server/errorHandler.ts`. Malformed JSON
  now returns a JSON `400` (not an Express HTML page), without leaking filesystem
  paths or stack traces; unknown `/api` routes return JSON `404`.
- **Zero-fabrication**: recipe-card export shows a neutral dash instead of
  fabricated "15 mins"/"30 mins"; algorithmic metadata recovery omits
  `cookTime`/`totalTime`/`servings` when there is no evidence rather than
  falling back to "20 mins"/"4 servings".
- **Single fraction parser**: `parseFractionToDecimal` now delegates to the one
  canonical parser in `src/schema/recipeValidator.ts`.
- **Regression coverage**: added Vitest suites for versioning, the shared Gemini
  client, Express wiring (malformed JSON, health, auth, headers, 404), rate
  limiting, metadata recovery, and ingredient quantity scaling.

### 🥄 Ingredient Scaling UX
- **Fixed missing spacing** when scaling quantities that have no recognized unit
  (e.g. `2 eggs` → `1 eggs`, `4 chicken breasts` → `2 chicken breasts`).
- **Conservative singularization** of known cooking units when the scaled amount
  is exactly one (e.g. `2 cups` → `1 cup`, `2 tablespoons` → `1 tablespoon`).
- **Preserved fractions, unicode fractions, and wikilinks** during scaling. Recipe
  Markdown serialization is unchanged — it always writes the original ingredient line.

### 🧪 Testing & Verification
- **153 / 153 Vitest tests passing** across **20 test files**.
- TypeScript typecheck (`tsc --noEmit`) passing with 0 errors.
- Production build clean; production regression (6/6), security verification
  (33/33), SSRF rebinding (48/48), image content-type (38/38), and vault lifecycle
  E2E (49/49) all passing.
- `bun audit` reports **no known vulnerabilities**.

---

## [0.2.6] - 2026-08-31

### 🎯 Deterministic Nutrition Serving Math
- **Fixed incorrect nutrition scaling when changing recipe serving counts** — the serving selector could previously cause displayed nutrition to decrease as the requested count increased, and estimation was repeated per count leading to AI variance.
- **Estimate nutrition once** for the recipe's complete ingredient batch; serving changes now perform pure local arithmetic.
- **Deterministic per-serving scaling** applied uniformly to calories, protein, carbohydrates, fat, fiber, and sodium.
- **No re-estimation on serving change** — changing 1 → 2 → 4 → 8 servings no longer calls Gemini or reinterprets the recipe.
- **Persistent serving denominator** — saved nutrition now stores total recipe nutrition plus the original/base serving count so it is self-describing and re-scalable.
- **Backward compatibility** — existing recipes with legacy per-serving nutrition (without a stored serving denominator) are preserved and interpreted under the legacy per-serving contract, with no re-estimation.
- **Unified display & export scaling** — the nutrition card, editor, and exported recipe cards use the same deterministic serving calculations.

### 🧪 Testing & Verification
- **107 / 107 Vitest tests passing**, including **15 new nutrition serving-math regression tests**.
- Production build, production regression (6/6), security verification (33/33), SSRF rebinding (48/48), image content-type (38/38), and vault lifecycle E2E (49/49) all passing.
- `bun audit` reports **no known vulnerabilities**.
- TypeScript typecheck (`tsc --noEmit`) passing and lockfile/frozen-install verification passing.

---

## [0.2.5] - 2026-08-30

### 🧠 AI & Nutrition Reliability
- **Fixed Gemini `504 DEADLINE_EXCEEDED` timeouts** affecting nutrition and macro calculations.
- **Reduced Gemini thinking to `MINIMAL`** for fast, deterministic structured JSON extraction across nutrition estimation, metadata recovery, and recipe grabbing.
- **Increased the Gemini request timeout** from 15 seconds to 25 seconds in `server/modelConfig.ts`.
- **Dynamic Gemini client refresh** when `GEMINI_API_KEY` changes, keeping the AI pipeline in sync with key rotation.
- **Preserved the multi-tier Gemini fallback architecture**: `gemini-3.7-flash` (primary) → `gemini-3.1-flash-lite` (fallback) → offline algorithmic estimator.

### 🔧 CI & Build Reliability
- **Added Bun lockfile consistency verification** to `.github/workflows/build.yml`.
- **Synchronized `bun.lock`** with the actual dependency tree and kept `--frozen-lockfile` enforcement in CI.

---

## [0.2.4] - 2026-08-30

### 🥗 Nutrition, Scaling & Macro Accuracy
- **Audited & Expanded Heuristic Nutrition Engine**: Refactored `server/nutritionEstimator.ts` to ensure strict thermodynamic Atwater energy balance ($4 \times \text{Protein} + 4 \times \text{Carbs} + 9 \times \text{Fat} \approx \text{Calories}$, ratio $0.96\text{--}1.01$).
- **Expanded Ingredient Coverage**: Added robust nutrient density data for whole grains (oats, barley, quinoa), legumes/tofu, nuts and seeds (walnuts, chia, almonds), dairy/milks, and fresh fruits.
- **Linear Serving Scaling**: Verified multi-serving batch estimation (1, 2, 4, 6, 8, 12 servings) with sub-4 kcal rounding variance and lossless round-trip serialization into Obsidian YAML frontmatter.

### 🔐 Security & Infrastructure
- **Express 5 Migration**: Upgraded backend to `express ^5.2.1` and `@types/express ^5.0.6` with updated path-to-regexp v8 SPA fallback (`app.get('/{*splat}')`).
- **Configurable CSP Frame Ancestors**: Added dynamic support for `CSP_FRAME_ANCESTORS` in `server/securityHeaders.ts` and `.env.example`, allowing flexible embedding inside Obsidian webviews and preview containers while maintaining strict clickjacking protection by default.
- **Dependency & SDK Updates**: Upgraded `@google/genai` to `^2.19.0`, `esbuild` to `^0.28.2`, and CI checkout to `actions/checkout@v7`.
- **Offline Deterministic Unit Testing**: Refactored `recipeGrabber.ts` and test suite to run hermetically without hanging on external network latency or upstream API load spikes.
- **Social Media & SEO Metadata**: Updated `og:image` and `twitter:image` tags in `index.html` referencing `/images/app_screenshot_1787266053153.jpg`.

---

## [0.2.3] - 2026-08-27

### 🚀 Enhancements & Features
- **Inline Markdown Instruction Rendering**: Instruction steps now correctly parse and render inline Markdown (bold `**`, italics `*`, code `\``) for clean typographic emphasis.
- **Clean Metadata Display**: Removed redundant duplicate servings sub-headers under ingredients, keeping primary serving counts in the top metadata panel.
- **Recipe-Aware Footer Recommendations**: Replaced hardcoded universal serving advice with smart, category-aware recommendations (e.g., cooling instructions for sourdough bread, warm serving notes for soups).
- **Strict Food Display Metadata Compliance**: Configured the Food Display panel to render strictly when actual presentation/food-display metadata exists, omitting the panel entirely when absent to prevent fabrication.
- **Robust Print & PDF Pagination**: Enhanced print media styles with page-break protection (`break-inside: avoid`) across ingredients, instructions, and cards for publication-quality PDF exports.

---

## [0.2.2] - 2026-08-23

### 🚀 Enhancements & Features
- **Vault Intelligence & Legacy Metadata Recovery**:
  - Added comprehensive vault health scanning to identify recipes with missing cook times, prep times, servings yields, or legacy unstructured metadata.
  - Implemented multi-tier metadata recovery: AI intelligence estimation powered by `gemini-3.7-flash` (primary) and `gemini-3.1-flash-lite` (secondary), backed by heuristic algorithmic extraction.
  - Non-destructive YAML frontmatter merging preserves all existing custom properties, author fields, external URLs, Dataview tags, and note body Markdown.
- **Shared Ingredient Markdown Rendering**:
  - Unified ingredient Markdown generation via `renderIngredientLine` across the entire codebase, eliminating duplicated logic and preventing formatting drifts between UI authoring and disk serialization.
- **Centralized Gemini Model Architecture**:
  - Established centralized model configuration in `server/modelConfig.ts` with explicit type safety across recipe scraping, nutrition analysis, and vault intelligence recovery.

### 🐛 Bug Fixes & Reliability
- **Recipe Importer Wikilink Preservation**:
  - Fixed recipe scraper and generator to retain bidirectional ingredient wikilinks (`[[Target]]` and `[[Target|Alias]]`) without double-wrapping or stripping user-curated links.
- **Production Server & Static Asset Bundling**:
  - Resolved production serving regression by properly injecting `NODE_ENV='production'` at build time via `esbuild` and serving static client assets from `dist/` with robust SPA fallback routing.
- **Multi-Timer Audio & State Resumption**:
  - Enhanced timer notification stability with Web Audio API context auto-resumption and independent alert channels across concurrent cooking timers.
- **Obsidian Markdown & Frontmatter Preservation**:
  - Verified 100% fidelity for Obsidian callouts (`> [!tip]`), instruction countdown timers, Dataview tag arrays, and shopping checklist states across iterative read/write cycles.

### 🔒 Security & Hardening
- **Reverse Proxy & Rate-Limiter Hardening**:
  - Hardened Express `trust proxy` configuration to correctly parse `X-Forwarded-For` headers and prevent IP spoofing or rate-limiter bypass attempts.

---

## [0.2.1] - 2026-08-22

### 🐛 Bug Fixes & Reliability
- **Nutrition Model Availability & Multi-Tier Cascade**:
  - Configured `gemini-3.6-flash` as the primary nutritional estimation model.
  - Added seamless secondary fallback to `gemini-3.1-flash-lite`.
  - Added an offline algorithmic culinary nutrition estimator as the final fallback when external AI models or API quotas are unavailable.
- **Graceful Quota & Rate-Limit Handling**:
  - Improved handling of Gemini quota (HTTP 429), model availability (HTTP 404), and transient API errors (HTTP 503).
  - Eliminated the misleading error message that incorrectly blamed ingredient measurements for upstream server/API connectivity issues.
- **Obsidian Wikilink Cleansing**:
  - Automatically sanitizes Obsidian wikilink syntax (`[[Ingredient|Alias]]` → `Alias`, `[[Ingredient]]` → `Ingredient`) in ingredient strings before sending to AI models, preventing prompt confusion while preserving note syntax on disk.
- **Frontmatter Validation & Serialization**:
  - Validates all macro and micronutrient values (`calories`, `protein`, `carbohydrates`, `fat`, `fiber`, `sodium`) prior to writing to YAML frontmatter.
  - Guarantees 100% preservation of existing recipe metadata, tags, callout blocks, wikilinks, instructions, and custom YAML frontmatter fields.

---

## [0.2.0] - 2026-08-15

### Added
- **Interactive Wikilink Intelligence**: Full support for wikilinks (`[[Ingredient]]`, `[[Target|Alias]]`) with contextual modal previews, backlink recipe exploration, and direct Markdown note creation in the vault.
- **AI Nutrition Estimation**: Server-side macro analysis powered by Gemini AI, calculating calories, protein, carbs, fat, fiber, and sodium per serving with YAML frontmatter persistence.
- **Obsidian Theme System**: Support for Obsidian Dark, Warm Parchment, and Nordic Sage themes with responsive contrast.
- **Official Rebranding**: Fully rebranded to **The Kitchen Codex** with modernized vault navigation and metadata.

---

## [0.1.1] - 2026-08-01

### Added
- **Fractional & Unicode Scaling**: Enhanced portion scaling engine with full unicode fraction support (`½`, `⅓`, `⅔`, `¼`, `¾`, `⅛`, `⅜`, `⅝`, `⅞`) and mixed-fraction parsing across recipes.
- **Recipe Editor Continuity**: Preserved note IDs and file system handles seamlessly when toggling between visual form and raw Markdown editor tabs.
- **Audio Chime Reliability**: Added Web Audio API context auto-resumption for timer alerts on mobile devices and background tabs.

### Security
- **SSRF Hardening**: Implemented comprehensive hex-encoded IPv6 and IPv4-mapped IPv6 validation for the recipe importer backend.

---

## [0.1.0] - 2026-07-15

### Added
- Native Obsidian vault synchronization using the browser File System Access API.
- Distraction-free interactive cooking mode with automatic multi-step timer detection and audio chimes.
- AI web recipe grabber and structured schema parser.
- 7-day weekly meal planner and synchronized categorized grocery shopping list.
- Dataview-inspired table view and rich recipe card grid.

