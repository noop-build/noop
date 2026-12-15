# Claude OAuth multi-account login verification

Date: 2026-09-16
Updated: 2026-11-15

The mainline path is the user's existing local `claude` CLI login (`claude-local`).
Noop spawns the Claude Agent SDK / `claude` binary and lets that CLI use
`~/.claude` and the OS Keychain. In-app OAuth (`claude setup-token`) and API
keys are optional extra accounts for multi-account use; they are not required
to start a Claude turn.

Verdict: optional Claude Code accounts can be added via a real Claude subscription
OAuth login (`claude setup-token`'s Authorization Code + PKCE flow), not just
an API key. Wired end to end: core login controller, account registry,
runtime credential injection (`CLAUDE_CODE_OAUTH_TOKEN`), IPC, and a Settings
UI paste-code flow. API-key accounts remain supported as another optional path.

## Why this shape, not Codex's device-code shape

Investigated by actually running `claude auth login --help`, `claude
setup-token`, and `claude auth status --help` against the real, locally
installed `claude` CLI (v2.1.270) — not assumed from memory. Findings:

- Claude has no ChatGPT-style device-code flow. `claude setup-token` runs an
  Authorization Code + PKCE flow against `claude.com/cai/oauth/authorize`;
  the redirect lands on a **hosted page**, not a localhost callback, which
  shows the user a one-time code they must **copy and paste back** into the
  CLI. There is no automatic "login completed" push notification the way
  Codex's `account/login/completed` JSON-RPC notification works — this is
  why the desktop UI needs a paste-code box instead of a "waiting for you to
  finish in the browser" spinner.
- `CLAUDE_CODE_OAUTH_TOKEN` is a real, CLI-documented env var for supplying a
  long-lived token headlessly (confirmed via strings in the compiled `claude`
  binary: `"Long-lived tokens (from `claude setup-token` or
  CLAUDE_CODE_OAUTH_TOKEN) are limited to inference-only..."`). This is the
  multi-account isolation mechanism used here — each account's minted token is
  encrypted and stored per-account (mirroring how API keys already work), and
  injected as `CLAUDE_CODE_OAUTH_TOKEN` into that account's spawned `claude`
  process only. This sidesteps the open question of whether the CLI's own
  keychain writes are scoped per `CLAUDE_CONFIG_DIR` — accounts never depend
  on the CLI's own keychain/file storage at runtime.
- `claude setup-token` mints a **1-year, inference-only-scoped** token — this
  is what real subscription logins into the desktop app produce. `claude auth
  login` (full-scope, keychain-backed) was investigated but not used: it does
  not obviously print a portable, scriptable token the way `setup-token`
  does, and portability is the whole reason multi-account isolation works
  here.

## What was built

- `packages/desktop/src/core/claude-oauth-login-controller.ts` (new):
  `DesktopClaudeOAuthLoginController` spawns `claude setup-token` headlessly
  (piped stdio, no TTY — the CLI already degrades to plain scriptable output
  in that mode), regex-parses the printed authorize URL, forwards a
  caller-supplied code to the child's stdin, and on success extracts the
  minted `sk-ant-oat...` token from stdout (falling back to reading the
  isolated `CLAUDE_CONFIG_DIR`'s `.credentials.json` if the CLI doesn't print
  it verbatim — a defensive fallback since this couldn't be confirmed without
  a real login). Also calls `claude auth status --json` once with the new
  token to fetch display identity (email, subscription type) — best-effort;
  a shape mismatch degrades to an unlabeled account rather than failing.
- `packages/desktop/src/core/claude-account-manager.ts`: accounts now carry
  `kind: 'apiKey' | 'oauth'` plus `email`/`planType`. New
  `startOAuthLogin()` / `submitOAuthCode()` / `cancelOAuthLogin()` methods and
  a `login` state machine (`idle` / `waiting` / `verifying` / `error`) on
  `status()`, mirroring `codex-account-manager.ts`'s shape where the flows
  are actually analogous. `runtimeAccounts()` now returns a discriminated
  `credential` (`{type:'apiKey', apiKey}` or `{type:'oauth', oauthToken}`)
  instead of a flat `apiKey` field.
- Threaded the discriminated credential through every layer that used to
  assume `apiKey: string`: `claude-agent-driver`'s `credentials.ts`
  (`CLAUDE_CODE_OAUTH_TOKEN` vs `ANTHROPIC_API_KEY`) and
  `ClaudeAgentDriverConfig`, `local-runtime-host`'s `claude-account-lanes.ts`
  (`NOOP_CLAUDE_ACCOUNTS` JSON) and `composed-worker-process.ts`,
  `agent-runtime-supervisor.ts`'s driver config type, and `main.ts`'s account
  → runtime-config mapping.
- IPC: `desktop:start-claude-oauth-login` (also opens the browser),
  `desktop:submit-claude-oauth-code`, `desktop:cancel-claude-oauth-login`,
  `desktop:open-claude-oauth-login` (re-open link), mirroring the existing
  Codex device-login IPC naming/shape.
- `ClaudeAccessPanel` (Settings UI): "Sign in with Claude account" button as
  the primary path; while a login is in flight, an inline "paste the
  authorization code" box with Confirm/Cancel/"Open link again"; the
  pre-existing API-key form is kept but demoted into a collapsed
  `<details>Use an API key instead</details>` per explicit instruction (API
  key stays supported, is no longer the primary flow).

## Observed results

| Check | Result |
| --- | --- |
| `claude-account-manager.test.ts` (11 tests: 7 pre-existing/updated + 4 new OAuth-flow tests against a fake `claude` subprocess) | Pass |
| `desktop` package full test suite (28 tests) | Pass |
| `desktop` package typecheck (main + renderer) | Pass, 0 errors |
| `desktop` package full production build (`tsc` + `vite build`) | Succeeds |
| `claude-agent-driver` test suite (9 tests, incl. 2 `credentials.ts` tests for both credential kinds) | Pass |
| `claude-agent-driver` typecheck | Pass, 0 errors |
| `local-runtime-host` test suite (2 tests, pre-existing/unaffected) | Pass |
| `local-runtime-host` typecheck + esbuild bundle | Pass; bundle confirmed to contain `oauthToken` plumbing (grep on built `worker-process.mjs`) |
| All other workspace packages typecheck | Pass, 0 errors — no regression from the discriminated-credential change |
| Headless Electron launch (`npx electron .`, 15s timeout) | Started without an immediate crash — same weak signal as the prior verification round, not a substitute for interactive testing |

## Residual risks / explicitly not verified

- **No real Claude subscription login was performed.** Nothing in this
  session authenticated a real Anthropic account, wrote to the real macOS
  Keychain, or touched the user's actual `~/.claude` config. The controller's
  URL-parsing and token-extraction logic is exercised only against a fake
  `claude` subprocess in tests (`claude-account-manager.test.ts`) that mimics
  the CLI's I/O contract as observed from a real (aborted-before-login)
  `claude setup-token` run — not from a completed one. Two things follow
  directly from this:
  - Whether `claude setup-token` prints the minted token to stdout verbatim,
    as assumed, is **not confirmed** — only inferred from the CLI's own
    stated purpose (headless/CI token export) and prior knowledge of this
    product's documented behavior. The `.credentials.json` fallback exists
    precisely to hedge this.
  - The exact fields `claude auth status --json` returns for email/plan are
    **guessed** (`account.email`, `account.subscriptionType`, with fallbacks)
    and parsed defensively — a shape mismatch silently degrades to an
    unlabeled account rather than crashing, so worst case is a missing label,
    not a broken login.
- **No click-through UI test.** Same as the prior Claude driver verification
  round: this repo has no Electron-UI E2E harness for any driver. The paste-
  code flow's actual usability (does the button say the right thing at the
  right time, does the input clear correctly) was not visually exercised.
- **Multi-account isolation is real for the token itself** (each account's
  `CLAUDE_CODE_OAUTH_TOKEN` is only ever injected into that account's own
  spawned process — this is exercised by `credentials.test.ts`), but whether
  running `claude setup-token` for a *second* account while a first is
  already signed in on the same machine causes any interference (e.g. via
  the host's own default `~/.claude` keychain entry, which the isolated
  `CLAUDE_CONFIG_DIR` staging directory does not touch until the flow
  completes) has not been tested with two real accounts.
