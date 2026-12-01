# Focused Development Verification

This document records the stable, focused verification commands introduced by
ARC-1A. They are developer feedback shortcuts, not a replacement for the
complete CI test plan.

## Recommended sequence

1. **During implementation:** run the directly affected tests and the matching
   focused slice below.
2. **Before independent audit:** run the focused slice plus the relevant CI
   group or directly affected regression files, then `bun run lint`.
3. **Independent targeted verification:** the auditor selects the affected
   source tests and relevant security/native boundaries.
4. **Comprehensive CI:** the full `scripts/ci/test-plan.mjs` assignment remains
   mandatory before integration.

## Prerequisites

```bash
bun install --frozen-lockfile
```

Native Vault tests require the local helper to exist:

```bash
bun run build:desktop:native
```

A fresh Linux environment also needs a C++17 compiler, Node N-API headers
containing `node_api.h`, and Linux headers containing `openat2.h` (typically
`linux-libc-dev` or the distribution equivalent). See
[`scripts/build-desktop-native.mjs`](../scripts/build-desktop-native.mjs) for the
exact checks.

No test timeouts are raised by these commands. The CI timeout values remain the
existing workflow values.

## Focused commands

| Area | Command | Representative coverage |
|---|---|---|
| SHISO conversation lifecycle | `bun run test:focus:shiso` | App-level conversation persistence and reload, UI continuity, and composition coverage |
| Nutrition review and Apply authorization | `bun run test:focus:nutrition` | Phase 4 review isolation, Phase 5 Apply authorization and integration |
| Provider and credential security | `bun run test:focus:providers` | Session-key routes, credential execution, provider registry and selection |
| Recipe image persistence | `bun run test:focus:images` | Image save, asset save, session assets, collision safety, editor save safety |
| Native Vault lifecycle | `bun run test:focus:vault` | Vault session authority, persistence/counts, desktop adapter/state/security and native filesystem helper |

These lists are intentionally curated. They are kept alongside the tests they
name, so a changed domain can be verified quickly without running the complete
Nutrition/SHISO corpus. The repository test-plan generator remains the
authority for complete coverage.

## Test-plan and build checks

```bash
node scripts/ci/test-plan.mjs --check
bun run lint
bun run build
git diff --check
```

The test-plan check must continue to report complete, non-overlapping coverage
of every discovered test file. New tests are automatically assigned by the
existing generator; no shard changes are required for ordinary additions.

## Existing CI groups

The focused commands do not replace the existing groups. For a broader local
run, use the same selection mechanism as CI:

```bash
node scripts/ci/test-plan.mjs --group fast --list-file /tmp/tkc-fast.txt
bun x vitest run --maxWorkers=4 --testTimeout=60000 $(cat /tmp/tkc-fast.txt)
```

The heavy and security groups additionally support `--shard i/n` as configured
in `.github/workflows/build.yml`. Native/desktop verification remains in
`.github/workflows/desktop-linux.yml`.

## Boundaries

- Do not delete or weaken tests to make a focused command pass.
- Do not add a second test runner or a parallel orchestration layer.
- Do not change CI sharding for a normal code change.
- Keep security tests under `tests/security/` so the existing plan classifies
  them correctly.
