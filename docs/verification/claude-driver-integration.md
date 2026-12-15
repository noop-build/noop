# Claude Code driver integration verification

Date: 2026-09-16
Verdict: Claude Code lands as a third driver with functional API-key multi-account
management, wired end to end through the same `AgentDriver`/Settings-UI path as
Codex and OpenCode. All automated checks pass. No live call against the real
Anthropic API was made or attempted — no real credential is available or was
sought in this environment (see Scope boundary below) — so live-account
behavior (actual model responses, real rate limits, real OAuth) remains
unverified and is called out explicitly rather than assumed.

## Mission execution

| Role | Responsibility |
| --- | --- |
| Coordinator (this session) | Scope, SDK investigation, implementation, verification, evidence capture |

Executed directly rather than through separate worker/reviewer sub-agents —
the work was tightly coupled protocol/type-derivation code where handing
context between agents would have cost more than it returned; each milestone
was still typechecked and test-verified before moving to the next, and the
plan's original path assumption (build in the private `noop` monorepo) was
caught and corrected before any code was written against it (see
`AGENTS.md`/`CLAUDE.md` at the repo root for the drift discovery that drove
this correction).

## Scope boundary

- v1 ships **API-key accounts only**. Claude Code's OAuth/subscription login
  (`/login`) is documented as unavailable in `-p` (print) mode, and no live
  device-login spike was run in this session — the user was offline and
  explicitly ruled out both live login testing and any access to the OS
  keychain or real stored credentials. This is a resolved v1 boundary, not a
  stalled spike; OAuth remains explicit future work.
- No macOS Keychain access was attempted (a `security find-generic-password`
  call was auto-blocked by the environment's permission classifier early in
  this session, and that boundary was respected rather than routed around).
- MCP is passthrough-only: `ExecutionProfile.mcpServerRefs` is acknowledged
  via a `compatibility.raised` event when non-empty, matching OpenCode's
  current `mcpServers: []` gap rather than regressing below it. No
  resolution infrastructure was built.
- No session fork for Claude. Automatic account transfer no longer exists for
  any driver: the Codex-only `nextAccount`/`transferAccount` path was removed,
  so a turn that hits a usage or rate limit fails with that error.
- The pre-existing drift between this repo and the sibling private `noop`
  monorepo (100+ diffing items across every shared package, discovered while
  scoping this task) was **not** reconciled — it's now documented in both
  repos' `AGENTS.md`/`CLAUDE.md` as an explicit, separate, unresolved
  decision for the user.

## What was built

- **`packages/unified-agent-runtime/src/drivers/claude`** (originally the
  `claude-agent-driver` package, since folded in): `ClaudeAgentDriver`
  implements the canonical `AgentDriver` interface on top of
  `@anthropic-ai/claude-agent-sdk`'s streaming-input `query()` API — one
  long-lived SDK session per Noop session (not a spawn per turn), fed via a
  small internal async prompt queue so multiple turns share one process.
  Maps the SDK's `system/init`, `assistant`, `user` (tool results), and
  `result` messages to the canonical event set (`thread.*`, `turn.*`,
  `item.*`, `approval.*`, `usage.updated`); everything else routes through
  `compatibility.raised` rather than being silently dropped. Binary
  supply-chain verification (`binary.ts`, sha256-checked, same pattern as
  Codex/OpenCode) is kept — direct inspection of the installed SDK
  (`node_modules/@anthropic-ai/claude-agent-sdk/{sdk.d.ts,manifest.json}`)
  confirmed `Options.pathToClaudeCodeExecutable` lets the driver point the
  SDK at an explicit, pre-verified binary instead of the SDK's own lazy-fetch
  path, so this didn't have to be abandoned as originally assumed.
- **`packages/desktop/src/core/account-registry-store.ts`** (new): the
  agent-agnostic 30% of `codex-account-manager.ts` (atomic private-file
  writes, the `SafeStorage` type) extracted out so a second account manager
  doesn't re-implement it. `codex-account-manager.ts` was refactored to use
  it — its own pre-existing test suite (`codex-account-manager.test.ts`,
  6 tests) still passes unchanged, confirming no behavior regression.
- **`packages/desktop/src/core/claude-account-manager.ts`** (new):
  `DesktopClaudeAccountManager` — API-key account registry on top of the
  shared store, deliberately not generalizing the login-mechanics half
  (Codex's device-code flow and Claude's absence of one are genuinely
  different shapes, not worth forcing into one interface).
- **Wiring**: `local-runtime-host/composed-worker-process.ts` (driver
  registration, `NOOP_CLAUDE_*` env parsing, multi-account "lanes" mirroring
  Codex's pattern), `agent-runtime-supervisor.ts` (new `claude` driver-config
  arm), `driver-preference.ts`, `noop-home.ts` (`accounts.claude.*`,
  `runtime.localDesktop.claudeHome()`/`fallbackClaudeHome`), a new
  `claude-runtime-selection.ts` (PATH-detected binary only — Claude is not
  bundled, matching `DESKTOP_LOCAL_AGENT_CATALOG`'s existing `bundled: false`
  for `claude`), and full Electron IPC (`main.ts`, `preload.ts`,
  `desktop-api.ts`) plus a new `ClaudeAccessPanel` in `DesktopSettings.tsx`
  reachable via the existing Settings → Driver flow once `claude` is
  selected.
- `packages/desktop/src/shared/local-agents.ts`: `claude`'s `management`
  flipped from `'coming-soon'` to `'supported'`, last, after everything else
  was verified.
- `AGENTS.md`/`CLAUDE.md` written (identical content) at the root of this
  repo and the sibling private `noop` repo, documenting the real (not
  aspirational) relationship between the two repos.

## Observed results

| Check | Result |
| --- | --- |
| `claude-agent-driver` typecheck | Pass, 0 errors |
| `claude-agent-driver` unit tests | 12/12 pass (`binary.test.ts` 3, `credentials.test.ts` 1, `index.test.ts` 8) |
| `desktop` package typecheck (main + renderer) | Pass, 0 errors |
| `desktop` package tests | 24/24 pass (7 new `claude-account-manager.test.ts` + 17 pre-existing, all green — zero regression from the `account-registry-store.ts` refactor) |
| `local-runtime-host` typecheck | Pass, 0 errors |
| `local-runtime-host` tests | 2/2 pass (pre-existing, unaffected) |
| All other workspace packages (`agent-protocol`, `agent-runtime-contracts`, `app-server`, `codex-agent-driver`, `opencode-agent-driver`, `orchestration-worker`) typecheck | Pass, 0 errors — confirms the shared contract changes didn't break any consumer |
| `local-runtime-host` esbuild bundle (`pnpm build`) | Succeeds; `ClaudeAgentDriver`/`CLAUDE_DRIVER_DESCRIPTOR` confirmed present in the bundled `worker-process.mjs`, and the bundle runs (`--help` works) — resolves the plan's flagged "esbuild bundling incompatibility" risk |
| `desktop` package full production build (`pnpm build`: `tsc` main + `vite build` renderer) | Succeeds end to end |
| Real local `claude` binary sha256 verification | Pass — `verifyClaudeBinary` run against the genuine locally-installed `claude` CLI (`which claude`), not just a synthetic test fixture; see `claude-driver-session-evidence.json` |
| Full scripted session through the real driver class | Pass — see evidence below |

## Evidence: captured session event sequence

`docs/verification/claude-driver-session-evidence.json` (generated by
`packages/unified-agent-runtime/scripts/verify-driver-session.mts`, runnable
with `npx tsx scripts/verify-driver-session.mts` from that package) contains
a full 12-step verification run and the complete canonical event log it
produced, using the real `ClaudeAgentDriver` class with only the outbound SDK
`query()` call dependency-injected (no credential, no network call — see
Scope boundary). Every other layer is real code: real binary sha256
verification, real `AgentDriver` session/turn state machine, real internal
prompt-queue mechanics, real event emission.

What it proves, concretely:

1. **One `query()` call serves multiple turns** (`single-query-call-after-turn-1`/`-2`, both `queryCallCount === 1`) — confirms the driver holds one persistent streaming-input session per Noop session rather than spawning a fresh process per turn, which was the central design decision in this plan (Claude's raw `-p` mode is one-shot; the Agent SDK's streaming-input mode is the persistent-session equivalent of Codex's app-server).
2. **Tool-call approval round-trips correctly**: `approval-requested-surfaced` → the driver's `canUseTool` bridge emits a canonical `approval.requested` event and blocks → the verification script answers it via `driver.respond()`, exactly as the (not-yet-built, future) Settings UI approval prompt would → `tool-approval-decision` confirms the SDK-side promise resolved `{behavior:'allow'}` → the turn completes with the `toolCall` item fully populated. This is the exact mechanism a real permission prompt in the app would use.
3. **Interrupt reaches the SDK**: `interrupt-called-query-interrupt` confirms `driver.interrupt()` calls the underlying `Query.interrupt()` exactly once for the targeted turn.
4. **Clean shutdown**: `shutdown-complete` with no thrown errors, confirming session/turn/event-queue state is fully torn down.

The captured event sequence itself (20 events across two turns) is the raw
canonical output a real consumer (the desktop renderer, or `AgentDriverRouter`
composing multiple drivers) would see: `thread.started` →
`thread.metadataChanged` → `turn.started` → user-message `item.started`/
`item.completed` → assistant-message `item.started`/`item.completed` →
`usage.updated` → `turn.completed`, then the same shape again for turn two
with a `toolCall` item and an `approval.requested`/`approval.resolved` pair
interleaved.

## Residual risks / explicitly not verified

- **No live Anthropic API call.** Everything above proves the driver's own
  logic is correct against realistic SDK message shapes (derived from
  reading the installed SDK's actual `.d.ts` files, not guessed from docs
  alone) — it does not prove the real `@anthropic-ai/claude-agent-sdk` +
  real `claude` binary + a real API key actually produces a session that
  matches those shapes. This is the natural next verification step once a
  real (test) Anthropic API key is available.
- A brief headless launch of the packaged Electron app (`npx electron .`,
  15s timeout) started without an immediate crash — a weak signal the wiring
  doesn't blow up at boot, but not a substitute for an interactive check: no
  tool in this session can drive or screenshot a native Electron window, so
  the actual click-through (add key → see it in the list → set default →
  remove) was not visually confirmed.
- **Settings UI has no automated UI-level test.** This repo has no
  Playwright/Electron-UI E2E harness for any driver (confirmed by checking:
  Codex's own `CodexAccessPanel` has none either) — `packages/desktop`'s
  established test convention is `tsx --test` over `src/core`/`src/shared`
  logic, not rendered-component or click-through tests. `ClaudeAccessPanel`
  typechecks and compiles cleanly into the production renderer bundle, and
  its account-manager backing logic is unit-tested, but the actual click
  flow (add key → see it in the list → set default → remove) was not
  exercised in a live Electron window in this session.
- **Repo drift (100+ items across 8 shared packages between this repo and
  the private `noop` monorepo) remains unreconciled** — documented, not
  fixed, per the scope decision above.
