# KCI-01-F2 live native-provider acceptance pathway

This directory contains the **owner-gated** live acceptance runner for the two
original KCI-01-F2 reproductions. Synthetic tests and the implementation agent
do not establish live success; this runner is intentionally refused unless the
owner explicitly authorizes a live session.

## Safety boundary

- It uses ONLY the configured native `chatgpt-plan` bridge. Paid API-key
  provider environment variables are deleted and there is no provider fallback.
- It never reads, copies or exports the production profile or its encrypted
  ChatGPT credentials. The bridge endpoint must be inside an owner-created
  disposable candidate profile directory under `/tmp` (mode `700`, endpoint
  file mode `600`).
- Every run gets a fresh temporary Vault inside the disposable root and deletes
  it after recording the final files. Production Vaults are never touched.
- Model, discovery and import calls are bounded; the app's own turn/tool limits
  also remain authoritative.

## Owner prerequisites (required before running)

1. Build/install the accepted candidate through the controlled installation
   procedure (not done by the implementation agent).
2. Launch that candidate with a **disposable** profile (`--user-data-dir` under
   `/tmp`, mode 700) and a temporary Documents root
   (`TKC_DESKTOP_DOCUMENTS_ROOT` under that same `/tmp` directory); never use
   the production profile or port. The safeguards disposable-profile pattern is
   in `TKC-ENGINEERING-EVIDENCE/.../TKC-DESKTOP-INSTALLATION-SAFEGUARDS.md`.
3. In that disposable window, the owner personally connects the ChatGPT-plan
   account (OAuth/plan consent owner interaction; do not copy production
   credentials).
4. Record the disposable process's loopback ChatGPT-plan bridge endpoint in a
   mode-600 JSON file inside that disposable root (default:
   `<disposable root>/kci01-f2-bridge-endpoint.json`):
   `{ "ok": true, "url": "http://127.0.0.1:PORT/...", "token": "...", "accountKey": "acct_..." }`.
   Do not copy the production profile's endpoint or credentials into it.
5. Explicitly authorize the live session with
   `TKC_KCI01_F2_LIVE_AUTHORIZED=1`.

## Run

```bash
TKC_KCI01_F2_LIVE_AUTHORIZED=1 \
TKC_KCI01_F2_DISPOSABLE_ROOT=/tmp/tkc-kci01-f2-disposable-profile \
TKC_KCI01_F2_BRIDGE_ENDPOINT_FILE=/tmp/tkc-kci01-f2-disposable-profile/kci01-f2-bridge-endpoint.json \
TKC_KCI01_F2_MODEL=gpt-6-luna \
bun x tsx scripts/kci01-f2/run-live-acceptance.ts
```

Output defaults to `<disposable root>/kci01-f2-live-acceptance.json` (override
with `TKC_KCI01_F2_LIVE_OUT`). It records every raw model response, capability
observation, working recipe identity/evidence and disposable-Vault saved file.
`liveSuccessObserved` is true only when genuine discovery, import into the
working recipe, author verification and the authorized canonical save are all
observed. If the provider is unavailable, declines web research, returns no
citable candidate, fails extraction or fails author verification, the result is
recorded as a failed live observation — never replaced with a synthetic success.
