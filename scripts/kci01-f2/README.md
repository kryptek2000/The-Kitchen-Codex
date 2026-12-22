# KCI-01-F2 — Owner UI acceptance procedure (manual, real app authority)

This directory no longer contains a custom live acceptance runner. The former
runner was removed in response to independent audit findings F2-1, F2-2 and
F2-3: it bypassed the mounted SHISO UI ports and canonical Vault save adapter,
could report a misleading reproduction-2 no-save result, and required extra
credential and filesystem containment logic.

**Live acceptance remains PENDING.** Automated scripted tests verify the repair,
but they are not live-provider acceptance. No installation, provider call,
credential access, or Vault write is performed by the implementation agent.

## Preconditions (all required)

1. Luna's targeted re-audit of the corrected draft PR #128 is complete and
   passes.
2. PR #128 CI is green.
3. The owner separately authorizes controlled candidate installation. The
   implementation agent and auditor must not install, deploy, merge, or modify
   the production installation.
4. Follow the mandatory safeguards procedure:
   `/home/bandit/Documents/TKC-Engineering-Evidence/TKC-ACI-LA1-INSTALLATION/TKC-DESKTOP-INSTALLATION-SAFEGUARDS.md`
   (build/package identity verification, graceful shutdown/quiescence,
   credential-excluded profile backup, Vault backups/rollback, controlled
   switch, and preservation checks).

## A. Prepare the candidate (after owner authorization)

1. Build and package the exact audited commit on a clean detached worktree,
   using the safeguards and package-verification steps. Do not reuse a stale
   build or modify production during the build.
2. If the owner only wants isolated UI acceptance, launch the verified staged
   package executable directly using a **disposable profile** and **disposable
   Documents root** under `/tmp` with a free application port other than
   production `38471` (safeguards §8 pattern; use a normal window, not a
   debugger/CDP harness). Otherwise, after the owner's separate controlled
   installation authorization, use the installed candidate through its normal
   launcher.
3. Never extract, copy, print, or store bridge tokens, OAuth credentials,
   profile credentials, or production profile files.

## B. Use the real application UI

1. Open the candidate's normal SHISO interface. Confirm the provider/model
   selection is the normal configured native `chatgpt-plan` route.
   - No mandatory second OAuth connection or separate ChatGPT account is
     required by this procedure. If the isolated profile has no configured
     connection, the owner may connect through the normal native UI only if
     they choose to do so; otherwise defer acceptance. If the owner prefers to
     reuse the existing connected profile after authorized controlled
     installation, use the normal installed window and the safeguards
     backup/restore procedure, without copying credentials or extracting tokens.
2. For clean Vault evidence, connect a fresh disposable test Vault folder under
   `/tmp` through the normal Vault-folder UI when possible. Do not use
   production recipes as acceptance fixtures. Record its initial recipe list or
   file count.
3. Do not use custom save adapters, direct Markdown serialization/writes,
   scripted `toolContext` ports, manually manufactured receipts, or bridge
   token extraction. Every operation must be observed through the real SHISO
   UI and the application's normal canonical Vault authority.

## C. Run the two owner acceptance scenarios

### Scenario 1 — explicit discovery/import/save (reproduction 1)

1. Start a fresh conversation and send exactly:

   `Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.`

2. If the model initially replies with an offer, promise, or a false "no web
   search" disclaimer, the application must not present that as final: it
   should recover within the same turn through the real SHISO loop and execute
   the mounted capabilities.
3. Confirm from the UI progress/observations that:
   - `discover_recipes` actually executed and returned provider-cited
     candidate(s);
   - `import_recipe` actually executed for a discovered candidate and the
     corresponding source page was extracted;
   - requested author `Bobby Flay` was verified from reliable source
     authorship before presentation/save;
   - the import was saved through the normal canonical Save path because the
     owner explicitly said `import to Vault`.
4. Close/reopen the saved recipe or reopen the Vault view and confirm the new
   canonical recipe file is present with its source URL, verified author, and
   expected ingredients/instructions.
5. **Fail** the scenario if the turn ends with only an offer/promise/false
   disclaimer, no discovery/import observation occurred, author verification is
   missing or mismatched without owner acceptance, or no canonical Vault file
   exists after explicit save.

### Scenario 2 — review-only continuation, no canonical write (reproduction 2)

1. Start another fresh conversation (and confirm the disposable Vault baseline
   is unchanged) and send exactly:

   `Find a Gordon Ramsay chicken recipe online and import it for review. Don't save it yet.`

2. If the first turn ends with an application truthful no-execution report
   rather than executing, send the normal owner follow-up:

   `do it`

   (The corrected application should normally recover within the first turn
   and may already have executed; the follow-up checks the real pending-objective
   continuation authority if needed.)
3. Confirm from the UI progress/observations that:
   - `discover_recipes` and `import_recipe` actually executed with the
     originating `Gordon Ramsay` author constraint preserved across any `"do
     it"` continuation;
   - the imported recipe is present as an **UNSAVED** working recipe with
     source authorship verified;
   - the originating `"Don't save it yet"` restriction blocks any model Save
     attempt and no `save_working_recipe` success occurs;
   - the disposable Vault recipe list/file count is unchanged and no new
     canonical recipe file exists.
4. **Fail** the scenario if no capability executed, author verification was
   lost on continuation, or any canonical Vault file was created/updated.

## D. Record redacted evidence

Record only manual, redacted observations:

- candidate commit/build identity and application version;
- timestamps, exact prompts sent, and real UI progress/tool observations;
- provider/model provenance shown by the app (`chatgpt-plan` route);
- scenario 1 saved recipe path/title and readback observations;
- scenario 2 unsaved workspace state and Vault-before/after file count;
- any failure/refusal text shown by the UI.

Do not record tokens, OAuth credentials, bridge endpoint values, production
profile files, or unrelated production Vault contents. Stop and report failure
honestly if any real UI observation is missing; never manufacture a receipt or
claim success from scripted tests.

## E. Cleanup and status

1. Shut down only the disposable candidate instance through its normal close
   path; verify its disposable listener/process is gone.
2. Remove disposable `/tmp` profile, Documents/Vault, and temporary files after
   copying only redacted evidence. Leave the production installation, profile,
   and Vaults unchanged.
3. Live acceptance remains PENDING until the owner completes this procedure on
   an audited, green-CI, separately authorized candidate and records genuine UI
   observations. Installation requires separate owner authorization after
   independent audit and green CI.

## Explicitly forbidden shortcuts

- No custom save adapters or direct Markdown/Vault writes for acceptance.
- No manually manufactured execution receipts or synthetic live-success flags.
- No bridge token extraction or credential copying.
- No mandatory second OAuth connection or separate ChatGPT account.
- No bypassing the real SHISO UI, pending-objective authority, F1 author
  verification, or turn-restriction/save protections.
- No production installation, merge, deployment, or release without separate
  owner authorization after audit and green CI.
