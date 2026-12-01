# Contributing to The Kitchen Codex

Thank you for helping improve The Kitchen Codex — a standalone, local-first
recipe vault and intelligent cooking workspace. Contributions, bug reports,
feature proposals and documentation improvements are welcome.

## Before you start

1. Check existing issues and pull requests.
2. Read the [README](README.md), [engineering guide](AGENTS.md) and
   [focused verification guide](docs/Focused-Verification.md).
3. For larger changes, open an issue or discussion before implementation so the
   scope and product direction can be agreed.
4. Keep one pull request focused on one coherent change.

Obsidian is optional. Contributions should preserve the standalone product,
local-first storage and existing user data. Do not assume an Obsidian vault is
installed or required.

## Ways to contribute

- Report reproducible bugs.
- Propose focused product improvements.
- Improve accessibility, documentation, packaging or developer ergonomics.
- Submit code changes with tests and verification evidence.
- Review existing behavior and identify regressions.

## Reporting bugs

Use the [bug report template](.github/ISSUE_TEMPLATE/bug_report.md). Include:

- The Kitchen Codex version or build commit.
- Operating system and runtime: native desktop, local browser, or optional
  Obsidian integration.
- The affected feature.
- Reproduction steps.
- Expected and observed behavior.
- Relevant sanitized logs or screenshots.

Include the Obsidian version only when the bug involves Obsidian integration.
Do **not** post API keys, tokens, credentials, private recipes, personal
conversations, Vault contents or other sensitive information. Use synthetic
fixtures and redact paths where necessary.

**Security vulnerabilities must not be reported in a public issue.** Follow
[SECURITY.md](SECURITY.md) and use the private repository advisory flow.

## Suggesting features

Use the [feature request template](.github/ISSUE_TEMPLATE/feature_request.md).
Explain:

- The problem or cooking workflow you want to improve.
- Why current behavior is insufficient.
- A proposed experience or behavior.
- Any relevant alternatives or examples.

Feature requests do not create a delivery commitment. New scope, releases and
product direction remain with the Product Owner and Principal Architect.

## Development setup

Bun is the canonical package manager.

```bash
bun install --frozen-lockfile
bun run dev
```

Open <http://localhost:3000>. AI credentials are optional for non-AI work; never
commit them.

Before submitting a code change:

```bash
bun run lint
bun run test
bun run build
git diff --check
```

Use the matching focused command for the affected area:

```bash
bun run test:focus:shiso
bun run test:focus:nutrition
bun run test:focus:providers
bun run test:focus:images
bun run test:focus:vault
```

The full CI test plan (`node scripts/ci/test-plan.mjs --check`) must remain
complete. Do not delete tests, skip assertions, raise timeouts or change CI
sharding merely to obtain a passing local run.

### Native desktop changes

The desktop shell has additional prerequisites: a C++17 compiler, Node N-API
headers and Linux headers containing `openat2.h`. Build the helper before native
Vault tests:

```bash
bun run build:desktop:native
```

Do not commit generated `.node` binaries, packages or local Vault data.

## Pull requests

Use the pull-request template. A good PR:

- explains the objective and scope;
- identifies changed functionality and preserved behavior;
- lists verification actually performed;
- includes security/data-integrity impact;
- includes independent audit evidence when required;
- calls out remaining limitations;
- avoids unrelated cleanup or generated artifacts.

Documentation-only changes should not be required to perform unrelated runtime
testing. Code changes should include focused tests and proportionate regression
coverage.

## Code and documentation style

- Follow the structure and conventions of the surrounding code.
- Keep security, Vault write, nutrition and provider boundaries explicit.
- Do not introduce a generic service container or a second authority for an
  existing domain decision.
- Prefer clear, current documentation over historical phase terminology.
- Never add credentials, personal data or private Vault content.

## Review and integration

The project uses independent audit before integration. The Principal Architect
controls scope, the Product Owner controls releases and canonical installations,
and the Independent Auditor verifies security and behavior. Passing local tests
alone is not release approval.

Merge, push, deployment and native installation permissions follow the
repository's owner-controlled workflow. Do not assume that opening a pull
request authorizes merge.

## Code of Conduct

All contributors are expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contribution is provided under the
project's [MIT License](LICENSE).
