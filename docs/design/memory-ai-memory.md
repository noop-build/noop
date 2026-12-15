# Memory: integrate ai-memory

Status: implemented as an opt-in (Settings → Bots & memory → Memory, off by
default). With it off, Noop's own store is used: `USER.md` and each bot's
`MEMORY.md`, written with `noop-orch memory` and delivered in the session
digest ([`unified-memory.md`](unified-memory.md) §3 and §5).

With the switch on, memory is handed to
[ai-memory](https://github.com/akitaonrails/ai-memory) (MIT, one Rust binary)
and Noop's own files are not delivered.
Facts about ai-memory below come from its documentation and source at commit
`6a14185` (v3.5.1). File references into ai-memory (`crates/…`, `hooks/…`,
`docs/…`) are relative to that repository at that commit. §9 lists what the
first run had to confirm; §11 onwards records the runs.

## 1. Why ai-memory

It solves the problem Noop has: one memory shared by many agent harnesses. It
already supports every harness in Noop's first release (Claude Code, Codex,
OpenCode, Pi, DeepSeek Harness, Hermes, Cursor, Grok). For Cursor, Noop uses
the Cursor Agent CLI only (decision 9).

| Noop needed | ai-memory provides |
| --- | --- |
| Capture what happened in a session | Lifecycle hooks in each harness report prompts, tool calls, and session start and end to the server. |
| Self-improvement after a session | Auto-improve: the server reviews each finished session with a model and writes validated edits to rule and procedure pages. On by default once a model provider is set. |
| What every bot knows about the user | The cross-project profile: a short list of how the user usually works, placed first in every session's startup text. |
| Memory delivered at session start | The session-start hook injects a bounded brief. |
| Keeping what a compaction removes | Pre- and post-compaction hooks write a checkpoint. |
| Searching older work | `memory_query` over MCP: full-text, entities, and links. No vector store needed. |
| Continuing after a change of harness | Handoffs: the next agent in the same place receives where the last one stopped. |
| Edit and undo | Memory is Markdown files in a git-versioned wiki. Pages can be edited by hand and restored. |

## 2. Decisions

| # | Decision |
| --- | --- |
| 1 | With the switch on, memory is ai-memory's job. Noop's own store and `noop-orch memory` are the default when it is off; only Noop's own review loop (the memory harness) is unbuilt. |
| 2 | ai-memory is connected through launch overrides (hooks, MCP entry, skills); the user's native harness configuration is not written. See §5. |
| 3 | Noop runs one more local process, the ai-memory server, as its own child process (not a LaunchAgent, §11 item 1). Memory is recorded only while Noop is running. |
| 4 | Each bot maps to one ai-memory workspace. The workspace is global: it is not tied to a folder or a repository. Sessions are routed to it per bot as described in §4. |
| 5 | The model that runs reviews is the default model of the bot's main harness (§7). |
| 6 | macOS first. |
| 7 | ai-memory is a git submodule, built from source, not pinned to a release. Updating the submodule triggers a rebuild and Noop's unit tests for the integration (§6). |
| 8 | Hooks are installed in native mode only (the `ai-memory hook` binary), never script mode (§4.2). |
| 9 | Only CLI harnesses are wired. For Cursor that means the Cursor Agent CLI (`cursor-agent`), not the Cursor IDE: IDE hooks inherit the whole IDE's environment, so they cannot tell bots apart (§4.3). |
| 10 | Workspace = `bot-<botId>`; project = the bot's normalized name (§4.4). Never a hard-coded name such as `main`. |
| 11 | A bot's memory is shared across every repository it works in. Memory, handoffs, and recovery snapshots mixing across repositories is expected behaviour, not a bug. |
| 12 | Capture, the brief, and handoffs all go through ai-memory's native hooks. Noop does not record events itself and does not call `/hook/batch` (§4.3). |
| 13 | Codex runs one `codex app-server` process per bot, not one per account, so that each bot's hooks see that bot's environment (§4.3). |
| 14 | Per-bot routing covers Claude Code, Codex, the Cursor Agent CLI, OpenCode, and Pi, through `AI_MEMORY_WORKSPACE` / `AI_MEMORY_PROJECT` from our fork (§4.3). |
| 15 | Noop ends a harness session after 10 minutes without activity, so that ai-memory's session-end work (summary, handoff, review) runs. The next message resumes the same session (§11 item 7). |
| 16 | A plain worker recruited from a bot's chat records into that bot's workspace and project. It gets the bot's ai-memory home only, not its identity or instructions (§11 item 8). |
| 17 | Memory holds no work state. Session instructions say so, and the ai-memory fork drops work-state lines at every page write and rejects `state` proposals from the review model (§15). |

## 3. How it fits together

```
Noop desktop
  |-- builds and ships the ai-memory binary
  |-- starts the ai-memory server as its child process
  |-- installs ai-memory's skills into its own directory under NOOP_HOME
  `-- starts each harness process with ai-memory's hooks, MCP server, and
      skills passed as launch overrides (§5), and for a bot with
        AI_MEMORY_WORKSPACE=bot-<botId>         (routes hooks to the bot, §4.3)
        AI_MEMORY_PROJECT=<bot's normalized name>
        AI_MEMORY_HOME=<NOOP_HOME>/ai-memory/brief-home   (turns the brief on)

Harness session started by Noop
  |-- hooks  -> report events to the ai-memory server
  |-- hooks  <- receive the startup brief and any handoff
  `-- MCP    -> search and write memory on request

ai-memory server (127.0.0.1:49374)
  |-- Markdown wiki in git (the memory itself)
  |-- SQLite index (derived, rebuildable)
  `-- scheduled review of finished sessions, using a model provider
```

The hooks do everything: they record the session's events and deliver the
brief and handoffs. Noop does not translate its event stream for ai-memory and
does not inject the brief itself. Noop hands the hooks to each harness at
launch (§5), so they exist only in sessions Noop starts. A session the user
starts in a terminal runs with the user's own configuration and is not
recorded. A Noop session without a bot environment is routed by ai-memory's
default rules (§4.1): to the repository's project in the `default` workspace,
not to any bot.

## 4. Routing a session to its bot

### 4.1 How ai-memory binds a hook event to a scope

Two layers, kept apart:

- **The hook mechanism is the harness's.** Claude Code, Codex, and the Cursor
  Agent CLI run a configured command at session start, prompt submit, after a
  tool call, and at session end, and pass the event as JSON on stdin
  (`session_id`, `cwd`, the prompt or tool call; Cursor sends
  `workspace_roots` instead of `cwd`, `hooks/_lib.sh:270-305`). The harness
  does not decide where memory goes, and the payload says nothing about which
  bot a session belongs to.
- **The scope is ai-memory's, resolved on the client.** The command the hook
  runs is ai-memory's. It reads the payload (`crates/ai-memory-cli/src/commands/hook.rs:1582-1584`),
  resolves a workspace and project from the event's `cwd`, appends them to the
  query (`&cwd=…&workspace=…&project=…`,
  `crates/ai-memory-cli/src/commands/hook_capture.rs:286-296, 765-835`),
  spools the event, and a background drain sends it to `POST /hook/batch`.

Client-side precedence (`crates/ai-memory-cli/src/marker.rs:860-945`,
`docs/marker-file.md:294-345`):

1. A repository-local `.ai-memory.toml` that declares settings, found by
   walking up from `cwd` (to `$HOME` inside it, to the checkout root outside
   it). It wins over everything below.
2. The home marker, `$AI_MEMORY_HOME/.ai-memory.toml`, else
   `$HOME/.ai-memory.toml`:
   1. `[routes.identity."host/path"]`, an exact match on the git remote;
   2. `[routes.path."~/…"]`, the longest matching path;
   3. root-level `workspace` / `project`.
3. Otherwise the git remote's canonical path name, in the `default` workspace.
4. Otherwise `basename(cwd)`.

`AI_MEMORY_IGNORE_MARKER=1` skips both markers. When a marker pins `project`
without aliases, the server does not re-route by git identity
(`crates/ai-memory-hooks/src/router.rs:4512-4515`), so a home marker with root
`workspace` and `project` pins every repository that has no local marker.

On the server, `HookQuery` carries `workspace` and `project`
(`crates/ai-memory-hooks/src/payload.rs:57-75, 741-742`), and
`resolve_project_ids_inner` uses them as given: workspace, else `default`;
project, else the strategy, else `basename(cwd)`
(`crates/ai-memory-hooks/src/router.rs:4471-4590`). The session-start brief and
handoff use the same resolver (`router.rs:2588-2620`).

Workspace and project are only string identifiers. Nothing ties them to a
directory; the directory only matters as an input to the client-side rules.

### 4.2 Native mode, not script mode

| Mode | What runs | Reads `AI_MEMORY_HOME` |
| --- | --- | --- |
| Native | The Rust binary: `ai-memory --data-dir … hook --event <e> --agent <a>` (`docs/install.md:569-571`) | Yes, before `$HOME` (`crates/ai-memory-cli/src/commands/path_util.rs:328-333`) |
| Script | A `.sh` file that POSTs with `curl` (`hooks/claude-code/user-prompt-submit.sh:13-20`) | No, only `$HOME` (`hooks/_lib.sh:10-15`) |
| Generated plugin | TypeScript that ai-memory writes into the harness: OpenCode, Pi, OMP, OpenClaw | For the home marker, since our fork's `ec0454c3`; scope comes from `AI_MEMORY_WORKSPACE` / `AI_MEMORY_PROJECT` |

Noop uses native hooks wherever a harness has them. OpenCode and Pi have no
native mode; their integration is the generated plugin, which Noop writes with
`ai-memory install-hooks --agent opencode|pi --apply --config-file` into
`<NOOP_HOME>/ai-memory/opencode/` and `<NOOP_HOME>/ai-memory/pi/` and loads at
launch: OpenCode through `OPENCODE_CONFIG_CONTENT` (plugin, MCP entry, skills
path), Pi through `--extension` and `--skill`. The user's own OpenCode and Pi
configuration is not written.

### 4.3 How Noop routes a session to its bot

ai-memory has no `AI_MEMORY_WORKSPACE` / `AI_MEMORY_PROJECT` variable, and
`ai-memory hook` has no `--workspace` or `--project` flag
(`crates/ai-memory-cli/src/cli.rs:3474-3527`). What exists:

- **Scope from the environment.** Noop starts each bot's harness with
  `AI_MEMORY_WORKSPACE=bot-<botId>` and `AI_MEMORY_PROJECT=<normalized bot
  name>`. These come from our ai-memory fork (`noop` branch, §6) and outrank
  every marker rule, including a repository-local `.ai-memory.toml`; a pinned
  project is never re-routed by git identity. The native hook, the shell
  library, the generated plugins, and the MCP bridge's launch scope all read
  them.
- **One shared brief home.** The session-start brief is only turned on by a
  marker's `[briefing] inject_on_session_start`; no variable or server setting
  does it. Every bot process therefore also gets
  `AI_MEMORY_HOME=<NOOP_HOME>/ai-memory/brief-home`, whose marker holds only
  that setting. It is the same for all bots and carries no scope.
- **No `AI_MEMORY_CAPTURE_OWNER`, no `/hook/batch`.** ai-memory lets an
  orchestrator switch native capture off and send the events itself
  (`docs/external-lifecycle.md`). Noop does not use it. With the home marker
  pinning the bot, native capture already lands in the bot's scope, and
  capture and the brief follow the same rule in every case.
**One process, one bot.** The variable is read from the environment of the
harness process, so a process must serve exactly one bot.

- **Claude Code** already qualifies. The Agent SDK starts one Claude Code
  process per chat, and Noop passes the environment per `query()` call.
- **Codex does not, as built today.** Codex gives hook commands a snapshot of
  the app-server's environment taken at start (`codex-rs/hooks/src/registry.rs:84`
  in the Codex repository), not a per-thread one, and Noop starts one
  `codex app-server` per account and runs many threads in it
  (`packages/unified-agent-runtime/src/drivers/codex/index.ts`). Two bots on one account
  would share one scope: the second bot's events would be recorded
  under the first, and it would start with the first bot's brief. Noop
  therefore starts one app-server per bot (and per account, when a bot uses
  more than one), lazily, when the bot has a chat in use. Measured on one
  machine, an idle app-server is about 110 MB (34 MB of that is the npm `node`
  wrapper, which starting the native binary directly avoids).
- **OpenCode** has the same problem: one `opencode acp` serves many sessions.
  Noop starts a separate `opencode acp` for each bot.
- **Pi** already qualifies: one process per session, and the bot's
  environment is kept with the session for a lazy restart.
- A bot rename changes its project, so Codex and OpenCode start a new process
  for it; the old one stays until the runtime restarts.
- **The Cursor IDE** never qualifies: its hooks inherit the whole IDE's
  environment, hence decision 9.

### 4.4 Bot names and the ai-memory key

- **Workspace** is `bot-<botId>`. It never changes, so renaming a bot does not
  move its workspace.
- **Project** is the bot's normalized name.
- **Names are unique**, enforced in the frontend. A new bot is called
  `new bot`; duplicates get a suffix: `new bot 1`, `new bot 2`, ….
- **Normalization** to fit ai-memory's name rule `^[a-z0-9][a-z0-9._-]*$`, at
  most 512 bytes (`hooks/_lib.sh:650`, `docs/marker-file.md:325-330`):
  lowercase everything; replace every character outside `[a-z0-9._-]` with
  `-`; collapse runs of `-`; trim leading characters that are not
  `[a-z0-9]`; cut to 512 bytes. `new bot 2` becomes `new-bot-2`.
- **Uniqueness is checked after normalization.** `New Bot` and `new-bot` are
  the same key and must not both exist.
- **Reserved names are refused:** `scratch`, `_global`, `_profile*`. Event
  capture never lands in those projects
  (`crates/ai-memory-hooks/src/router.rs:4567-4580`).
- `botId` must itself fit the same rule (lowercase, `[a-z0-9._-]`).

Open items are in §8: names that normalize to nothing, and renames.

### 4.5 Caveats

- **A repository-local `.ai-memory.toml` wins over the home marker** (§4.1,
  rule 1). A bot session in such a repository has its brief and handoff
  and its capture resolved to that repository's scope, not the bot's. No
  switch turns this off for hooks. It only affects users who put a marker in a
  repository themselves, and the upstream change in §4.3 closes it.
- **`AI_MEMORY_HOME` may do more than move the marker.** ai-memory also uses it
  to locate other agents' homes, such as the Codex and Claude directories used
  for session naming and native session import
  (`crates/ai-memory-cli/src/commands/plugin_origin.rs:137`). Inferred from the
  source, not tested.
- **MCP without a session id.** A static HTTP MCP entry that sends no session
  id falls back to one active-project pointer per user, so the last active bot
  wins for unscoped calls (`docs/auto-scope.md:27-33, 98-120`). The
  session-less stdio bridge fills a launch scope from the home marker it can
  see (`mcp_bridge.rs:166-182`), so with the bot's `AI_MEMORY_HOME` inherited
  it should default to the bot's scope (inferred). Explicit
  `workspace` + `project` in a call always wins.
- **A session belongs to the agent it was first recorded under.** An event
  for the same session under another agent label is dropped
  (`dropped_collision`, `docs/external-lifecycle.md:190-200`).

## 5. What Noop changes on the user's machine

Noop does not write into a harness's own configuration (`~/.codex`,
`~/.claude`, `~/.claude.json`, `~/.cursor`, or an account home's equivalents).
Configuration has two layers:

- **The user's native configuration** is read, never written. Noop reads skills,
  MCP servers, and model settings from it.
- **Noop's overlay** lives under NOOP_HOME and is applied when Noop starts a
  harness, through that harness's non-persistent override channel. It wins
  over the native configuration for Noop's sessions only. The default model per
  harness (`<NOOP_HOME>/config/harness-overrides.json`, Settings > Default
  models) and everything ai-memory needs are overlay.

If a setting ever needs to change the user's native configuration, it gets its
own explicit action. There is none today.

The only files Noop writes in `~/.codex` are data files: `noop-quota.json`, and
a copied conversation file when a Codex account is switched automatically.

What `ai-memory setup` would write, and how Noop passes it instead (only while
memory is on):

| ai-memory piece | Codex | Claude Code | Cursor Agent CLI |
| --- | --- | --- | --- |
| Lifecycle hooks | `-c hooks.<Event>=...` on `codex app-server` | Agent SDK `settings` (flag settings layer) | Noop plugin via `--plugin-dir` |
| MCP server | `-c mcp_servers.ai-memory.*`, with `AI_MEMORY_AUTH_TOKEN` in the lane env | Agent SDK `mcpServers` (`ai-memory mcp-bridge`) | Noop plugin |
| Agent Skills | `skills/extraRoots/set` (in memory, per app-server) | Agent SDK `plugins` (local plugin) | Noop plugin |
| Hook trust | `hooks.state.<key>.trusted_hash` in each `thread/start` / `thread/resume` `config` | not needed | not needed |

The hook definitions match what `ai-memory setup` writes, and are built by
`packages/desktop/src/core/ai-memory/hooks.ts`. Skills are generated with
`ai-memory install-skills` into `<NOOP_HOME>/ai-memory/skills` when the server
starts. Codex hooks passed with `-c` belong to the session-flags layer, which
is not managed, so Codex needs trust for them. Noop reads each hook's key and
hash from `hooks/list`, then passes the trust as a thread config override,
which also lands in the session-flags layer. Nothing is persisted.

Noop also keeps one small directory per bot, holding that bot's
`.ai-memory.toml` (§4.3). It lives under `~/.noop`, not in any harness's
configuration.

Rules for Noop:

- **Native hooks only.** The hooks are native hook commands (§4.2).
- **No per-user service.** Noop starts the server itself (§11 item 1) and never
  runs `ai-memory setup` or `uninstall`.
- **Only Noop's sessions are recorded.** A harness the user runs outside Noop is
  unaffected.
- **Turning memory on or off** restarts the runtime when no turn is running.
  Otherwise the change applies from the next runtime start.
- **Accounts added inside Noop** get the same overrides. Their homes are not
  written either.
- **A user who already runs ai-memory keeps their install.** Noop uses a server
  that already answers, and leaves the user's own ai-memory wiring in their
  native configuration alone.

## 6. Build and update

- **Submodule** at `vendor/ai-memory`, tracking the `noop` branch of our fork
  (`github.com/jazelly/ai-memory`). `noop` is upstream `main`
  (`github.com/akitaonrails/ai-memory`) plus Noop's own commits, and is always
  rebased onto upstream `main`; it is force-pushed after each rebase.
- **Build script** `packages/desktop/scripts/build-ai-memory.mjs` runs
  `cargo build --release` for the binary and builds the TypeScript client in
  `companions/ai-memory-ts`. It records the built commit and does nothing when
  the submodule commit has not changed. The desktop `dev` and package scripts
  call it. The build needs the Rust toolchain named in the submodule's
  `rust-toolchain.toml`.
- **In dev** Noop copies the built binary and its `hooks/` directory to
  `~/Library/Application Support/Noop/ai-memory/` and runs it from there. Hook
  commands embed the binary's path, and a repository under `~/Desktop` is not
  readable from every context.
- **Packaging** puts the binary and its `hooks/` directory in the app's
  resources (not yet in the packaging configuration). Hook commands are built
  at every launch from the current binary path, so an app update needs no
  re-wiring.
- **Tests** are unit tests of Noop's integration code, run on every submodule
  update: the hook, MCP, and skill overrides passed to each harness (the hooks
  are compared with `setup`'s output), the arguments and environment of each
  `ai-memory` call, each bot's scope variables and the shared brief home, one Codex
  app-server per bot, bot-name normalization and uniqueness, how provider
  settings are derived from a bot's main harness, and how health-check output
  is read.
  No test calls a real model.
- **No version pin.** When upstream changes an interface, the unit tests fail,
  and the integration is updated to the new behaviour. No support for older
  ai-memory versions.

## 7. The review model

Reviews need a model provider. Without one, ai-memory still captures, searches,
and writes rule-based session summaries, but nothing is learned.

The decision is that a bot's reviews use the default model of that bot's main
harness. ai-memory's providers map to harnesses as follows:

| Bot's main harness | ai-memory provider | Notes |
| --- | --- | --- |
| Codex | `codex` | Reuses the Codex CLI's login; copies no credentials. |
| Cursor | `cursor` | Calls the logged-in `agent` CLI in read-only mode. |
| OpenCode | `opencode` | Needs `OPENCODE_API_KEY`. |
| Copilot | `copilot` | Needs a Copilot subscription. |
| Claude Code | `anthropic` | API key only. ai-memory's documentation says Anthropic currently refuses subscription logins from third-party apps. |
| Others | `openai-compat` | Any OpenAI-compatible endpoint. |

Two limits found in the documentation:

- The provider looks like a setting of the whole server, not of a workspace.
  If that holds, the first version uses one provider for every bot, taken from
  the user's connected harnesses.
- A bot on Claude Code with only a subscription login has no provider of its
  own. It uses another connected harness's provider, in the order Codex,
  Cursor, Copilot, OpenCode.

The provider is chosen in the order Codex, Cursor, Copilot, OpenCode, and is
passed to the server Noop starts through environment variables. With none
available, memory is still on and Settings says that nothing is learned.

Review thresholds, set through the server's environment: a session needs at
least 8 recorded events (ai-memory's default) and 30 seconds (default 120);
the scheduler runs every 10 minutes (default hourly); the session page is
consolidated by the provider at session end. ai-memory reviews a session only
once it has been finished for 10 minutes, so a review lands 10 to 20 minutes
after the session ends.

## 8. Open

| Question | Owner |
| --- | --- |
| A bot name that normalizes to nothing (for example a name written only in Chinese). Fallback to `bot-<botId>`, to pinyin, or something else. | Maintainer |
| Renaming a bot changes its project key. Migrate the old project's memory to the new key, or keep the old key as an alias. | Maintainer |

## 9. First run: what it must confirm

Use a real task on this repository, not a toy prompt.

1. The submodule builds on macOS and the server answers `GET /healthz`.
2. Noop's launch overrides wire Claude Code, Codex, and the Cursor Agent CLI,
   on the user's own account and on one Noop-managed account, without writing
   any harness configuration (§5).
3. A Noop session on each harness shows up in ai-memory with its events.
4. The next session on the other harness starts with a brief that reflects the
   first one.
5. With the `codex` provider set, a finished session produces a review and at
   least one page edit.
6. Whether the provider can differ per workspace (§7).
7. Turning memory on and off leaves the harness configuration files
   byte-for-byte unchanged.
8. The native hook inherits the harness's environment (`AI_MEMORY_HOME`) for
   Claude Code, Codex, and the Cursor Agent CLI.
9. What else a per-bot `AI_MEMORY_HOME` changes: Codex and Claude directory
   lookups, session naming, native session import (§4.5).
10. A repository-local `.ai-memory.toml` overrides the bot's home marker as
    described in §4.5, and what the bot's session then receives at start.
11. End to end with a normalized name: a bot named, for example, `New Bot 2`
    gets its events, brief, handoff, and MCP results in `bot-<botId>` /
    `new-bot-2`, and two bots in the same repository at the same time stay
    apart, including two Codex bots on the same account.

## 10. What stays in Noop

- Bot identity and teams ([`bot-messaging.md`](bot-messaging.md)).
- Bot names: uniqueness and normalization into the ai-memory project (§4.4).
- Skills and MCP unification, unchanged.
- Passing ai-memory's hooks, MCP server, and skills as launch overrides (§5),
  building the binary, the settings that turn memory on and off.
- Starting one harness process per bot (Codex app-server, OpenCode `acp`, Pi)
  with that bot's scope variables.

Not built (see `unified-memory.md`): the review loop and its reviewer pool,
the compaction history, and linking each harness's native memory. Noop's own
bounded memory files and `noop-orch memory` are built and are the default when
ai-memory is off.

## 11. First real run, 2026-11-21

Sections 11 to 14 record runs made while Noop still wired ai-memory with
`setup` and `uninstall`. Since 2026-11-23 Noop passes the same pieces as launch
overrides instead (§5). The findings about hooks, trust, and routing still
apply.

Run on macOS with ai-memory 3.5.1, a dedicated profile
(`~/.noop-profiles/ai-memory-verify`), and three bots: Claude Code
(Sonnet 5.5), Codex and Codex 2, both Codex bots on the same account. Frontier tasks
`fix-git` and `sqlite-db-truncate` were run through
`orchestration-real-run.mjs --as-bot`. ai-memory's wiring was removed from the
machine afterwards; the data directory was kept.

### What held

| Check | Result |
| --- | --- |
| Six task runs (Claude Code ×3, Codex ×1, Codex 2 ×2) | All passed the task verifier and all eight orchestration observations. |
| Claude Code session routed to its bot | Yes. The Claude Code bot's sessions are in its own workspace and project. |
| Codex session routed to its bot | Yes. Each Codex bot has its own workspace and project. |
| Two Codex bots on one account kept apart | Yes. One app-server per bot, each with its own `AI_MEMORY_HOME`. |
| Bots cannot see each other's memory | Yes. A search for the Claude Code bot's lesson finds it only in the Claude Code bot's project. |
| Review with the `codex` provider | Yes. It wrote `procedures/recover-detached-head-commits.md` (1,796 bytes, confidence 0.94) from the Claude Code bot's session, with quoted evidence, and approved it. |
| Consolidation at session end with a provider | Yes. The Codex 2 bot's session page was rewritten into a readable summary. |
| `uninstall --apply` restores the configuration | Yes. `~/.claude/settings.json` and `~/.codex/hooks.json` are identical to the copies taken before setup, and no `ai-memory` entry is left in `~/.claude.json` or `~/.codex/config.toml`. |

### What did not hold

These change decisions above. Each needs a fix before memory can be turned on
for a user.

1. **The server cannot run as a LaunchAgent.** The server inspects every
   session's working directory. macOS does not let a background agent read
   `~/Desktop`, `~/Documents`, or `~/Downloads`, and the read hangs. Events
   from such a directory fail, and the hook batch stops at the first failure,
   so later events from other directories wait behind it: 168 events were
   stuck in the first run. ai-memory's remedy is Full Disk Access granted by
   hand. Started from a shell, the same server drained the backlog at once.
   **Noop must start the server as its own child process** (`setup
   --no-service`), which changes decision 3 and §5. Memory is then captured
   only while Noop is running.
2. **In dev, the binary under `vendor/` cannot be used for the service or the
   hooks' server.** The repository is under `~/Desktop` on this machine, and
   the LaunchAgent pointing at it never listened. Moot once item 1 is done,
   but the binary the hooks call should still live outside the repository.
3. **Codex does not run new hooks until they are trusted.** After `setup`,
   all eight ai-memory hooks were `untrusted` and Codex captured nothing. The
   Codex TUI trusts them through `hooks/list` and `config/batchWrite`
   (`hooks.state.<key>.trusted_hash`) on the app-server. Noop has to do the
   same after the user agrees in onboarding; a Noop user never opens the Codex
   TUI.
4. **A bot receives nothing at session start by default.** With the marker as
   built, the session-start hook returned `{}` in the Claude Code bot's second and third
   sessions. Three separate reasons:
   - The brief is off unless the marker has
     `[briefing] inject_on_session_start = "true"`.
   - Even with it on, the brief was empty: it is made from pinned pages and
     `_rules/` and `_slots/` pages, and a bot's project has none until a
     review writes one. The `procedures/` page did not appear in it.
   - Handoffs are matched on the working directory. A bot that starts its next
     chat in another directory does not get the previous chat's handoff.
   The memory is reachable on request: `memory_query` in the Claude Code bot's project finds
   the procedure. Nothing makes the bot ask.
5. **Without a model provider the memory is empty of content.** The rule-based
   session page lists "2 prompts, 3 completed tool calls" and event kinds such
   as `tool non-file`. A provider must be configured when memory is turned on.
6. **Default thresholds skip short work.** A review needs a session of at
   least 120 seconds; these task sessions lasted 41 to 96 seconds, and the
   review above only ran with the threshold lowered by hand. The scheduler
   runs hourly. LLM consolidation at session end is off by default
   (`AI_MEMORY_CONSOLIDATE_ON_SESSION_END=true`).
7. **Nothing is consolidated until the session ends, and Noop's sessions do
   not end.** The summary page, the handoff, and the review all follow
   `session-end`. Noop keeps a Claude process and a Codex thread open until
   the chat is closed or the app quits. In this run sessions ended only
   because the runtime restarted between runs. Noop needs to end idle
   sessions.
8. **A worker recruited by a bot is not routed to that bot.** A plain
   (non-bot) worker carries no `AI_MEMORY_HOME`, so its events went to
   `default / workspace`, where the actual work of every run was recorded.
   The bot's own project holds only the delegation and the worker's report.
9. **Every harness process on the machine is captured, not only Noop's.**
   An unrelated script that started `claude -p` in the home directory every
   few seconds produced 159 of the 176 recorded sessions.

### Measurements

- Stored per bot after these runs: Claude Code 3 pages / 4,221 characters from 35
  events; Codex 1 page / 1,492; Codex 2 2 pages / 2,691. The whole data directory
  is 97 MB, of which the wiki is 852 KB and the database 7.4 MB.
- A session-start handoff, when one is delivered, is about 4,400 characters.
- An active `codex app-server` used 326 to 331 MB, not the 110 MB measured on
  an idle one (§4.3). One Codex process per bot costs about as much as one
  Claude chat.
- ai-memory adds six Agent Skills and 27 MCP tools to every session's listing.

## 12. Second real run, after the fixes, 2026-11-21

Same machine and profile as §11, with items 1 to 8 of §11 fixed (item 9 is
not). Two bots, Claude Code (Sonnet 5.5, claude.ai subscription) and Codex
(default model, ChatGPT Plus), each ran Frontier `fix-git` as
coordinator; the Claude Code bot ran a second session afterwards. The review provider was
`codex`, on the same ChatGPT Plus login as the Codex bot.

### What the fixes changed

| §11 item | Fix | Result |
| --- | --- | --- |
| 1. Server as a LaunchAgent | Noop starts `ai-memory serve` as its child; `setup --no-service` | Holds. No plist; the server's parent is Noop's main process; it exits within a second of quitting Noop and restarts with Noop. An already running server is used as it is. |
| 2. Binary in the repository | Copied to `~/Library/Application Support/Noop/ai-memory/` in dev | Holds. All 11 Claude Code and 8 Codex hook commands point there. |
| 3. Untrusted Codex hooks | Noop trusts ai-memory's hooks through `hooks/list` and `config/batchWrite` | Holds. All 8 hooks trusted after turning memory on. |
| 4. Nothing at session start | `[briefing] inject_on_session_start = "true"` in the bot's marker | Partly. The Claude Code bot's second session received 3,135 characters: the cross-project profile and the titles of 7 recent pages, including the reviewed procedure and gotcha. Page bodies are not included: ai-memory puts full pages in the brief only from `_rules/`, pinned and slot pages, and no setting makes the review write there. Handoffs stay matched on the working directory. |
| 5. No provider | Codex, then Cursor, Copilot, OpenCode, passed to the server's environment | Holds. Session pages are rewritten into readable summaries at session end. |
| 6. Thresholds | 30 s minimum session, scheduler every 10 minutes, consolidation at session end | Holds. Reviews wrote `gotchas/git-checkout-theirs-can-discard-target-branch-changes.md` (0.84) for the Claude Code bot and `procedures/recover-changes-after-checkout.md` (0.94) for the Codex bot, both approved. |
| 7. Sessions never end | Idle sessions end after 10 minutes; the next message resumes them | Holds. Claude's session ended exactly 10 minutes after its last turn, Codex's 11 minutes after (Codex unloads a thread 60 s after the last unsubscribe). A follow-up in a reclaimed chat resumed the same session id; ai-memory kept one session and consolidated it again. |
| 8. Workers outside the bot | A plain worker recruited from a bot's chat gets the bot's ai-memory home | Holds. Both coordinators' workers are recorded in their own bot's workspace and project. |

Turning memory off restores `~/.claude/settings.json`, `~/.codex/hooks.json`,
the instruction files and the skill directories exactly.

### Found in this run

1. **Codex trust entries were left behind** when memory was turned off: eight
   `hooks.state` tables in `~/.codex/config.toml`. Fixed: Noop removes them
   before `uninstall`.
2. **A server crash showed its raw log in Settings.** Fixed: one sentence,
   details in the main-process log.
3. **The cross-project profile learns from Noop's own prompts.** A profile page
   ("never refuse a direct user request because you were a worker") was drawn
   from Noop's worker preamble in three projects, and the profile is injected
   into every session on the machine. This is ai-memory's profile learning
   doing what it is built for; the input is wrong, not the mechanism.
4. **Global search crosses bots.** `memory_query` with `global=true` finds any
   bot's pages from any bot. Per-project search stays isolated.
5. **Reviews queue behind older sessions.** The scheduler reviews one session
   per scope per tick, oldest first, so with a backlog a review landed 20 to
   32 minutes after the session ended. Restarting Noop restarts the
   scheduler's timer.
6. **Restarting the runtime ends live sessions early.** Registering a new
   project restarts the runtime, which ended the Claude Code bot's first session before its
   idle timeout. Harmless for memory (the session ends and is consolidated),
   but it is not the idle path.

### Measurements

- Claude Code process about 400 MB; Codex app-server about 450 MB, unchanged
  after its threads are unloaded; ai-memory server 231 to 361 MB.
- Turning memory on takes 8 to 14 seconds; off about one second.

## 13. Noop's own prompts stay out of memory, 2026-11-22

ai-memory's hooks record user prompts and tool calls. They never see a
harness's system prompt or Codex's developer instructions. §12 item 3 came
from Noop sending its fixed orchestration rules as user messages, which
ai-memory then read as the user's own words.

What changed:

- **Worker rules go in the session's instructions.** The worker's identity,
  working rules, `noop-orch` commands, report format and the rules after
  `worker_done` (plus the bot's charter for a recruited bot) are the worker
  session's `instructions`: Claude Code's system prompt append, Codex's
  `developerInstructions`. They persist across resume and idle reclaim.
- **A task message carries only the task.** The first and every follow-up
  user message to a worker is `Task <id> · Dispatch <id> · your handle
  dispatch:<id>`, the optional leader context, and the spec.
- **Messages only wake the coordinator.** The user turn a coordinator receives is
  one line naming the sender and type (`New mail: 1 message (worker_done from
  dispatch:…). Run `noop-orch check` to read it.`). The content reaches the
  coordinator as the output of `noop-orch check`.

Checked with Frontier `fix-git` as the Claude Code bot and the Codex bot: both
passed. In all four sessions ai-memory recorded no Noop rule text; the
workers' only user prompt was the header and the spec, the coordinators' were
the objective and the wake line. Codex's session file shows the rules as a
developer message; both workers followed them (correct IDs on `worker_done`,
the report format) and both coordinators ran `check` after the wake. Session
pages and reviews of these sessions contain no Noop rules. The profile pass
did not run during the check, so that profile learning no longer picks up
these rules is expected but not yet observed.

Left as they are:

- The profile page learned before this change is still in the data directory
  and is still injected at every session start, until it is deleted.
- A chat's title falls back to its latest user message, so a coordinator chat
  without a recap title shows the wake line.

## 14. Token cost with and without memory, 2026-11-22

Cursor became a memory harness in this round: `setup --agent cursor`, and the
Cursor driver passes the bot's `AI_MEMORY_HOME` and reports usage. Review
moved to provider `cursor` with model `auto`. Three bots, named after their
harness: Claude Code (Sonnet 5.5), Codex (`gpt-6.2-sol`) and Cursor (`auto`).
Each ran Frontier `fix-git`, `sqlite-db-truncate` and `regex-log` three
times: with memory off, with memory on from an empty store (cold), and again
after the cold sessions had ended and been reviewed (warm). Every condition
ran once, so the deltas are single samples. Token totals are the round's
coordinator plus worker, input + cached input + cache write + output, from
`round.json` `tokenUsage` (spot-checked against Claude transcripts and Codex
rollouts).

| Bot | Cold vs off | Warm vs off | Per-task range (warm vs off) |
| --- | --- | --- | --- |
| Claude Code | +2.4% | −2.7% | −9.6% to +5.7% |
| Codex | −3.2% | −1.6% | −7.8% to +5.7% |
| Cursor (re-run after the fixes below, fix-git and sqlite only) | +37.9% / +74.3% | +45.0% / +26.6% | |

All task verifiers passed. Findings:

- **Memory does not save tokens on these tasks.** The brief is the titles of
  the 10 most recent pages, no bodies (§12, item 4), 0.3k to 2.3k tokens per
  session. Claude Code and Codex never called an ai-memory tool. Only Codex's
  reviews produced reusable pages (two gotchas, one procedure); Claude Code's
  and Cursor's produced none. Run-to-run noise (about ±10%) is larger than
  any memory effect.
- **Cursor costs more with memory on.** Its coordinator calls `memory_query`
  and searches the home directory for the `recruit-bots` skill, which Cursor
  cannot see (`orchestration-prompts.ts` tells it to use the skill). The
  search happens with memory off too, but longer runs magnify it. When the
  coordinator reads `worker_done` inside its first turn there is no wake
  turn, and `orchestration-real-run.mjs` waits until its timeout and marks the
  wake checks failed. Fixed after these runs: the Cursor driver now always
  passes the orchestration skills dir as `--plugin-dir`, so Cursor loads both
  Noop skills. A memory-off `fix-git` rerun (`fix-git-20261122-213826`) read
  `recruit-bots/SKILL.md` on its first tool call, ran no `find`, passed all
  checks, and used 336,542 tokens against the 370,237 baseline (one run each,
  within noise). The Cursor memory numbers above predate this fix.
- **Review with Cursor `auto` needed a patch.** ai-memory's Cursor provider
  told the model to read `request.md` and not to use tools; `auto` refused.
  The prompt now asks it to read the file with its read tool. This account's
  team allows only `auto`.
- **Fixed: the review provider captured itself.** Every provider run was a
  Cursor session for the global hooks, and its session end queued the next
  consolidation: 297 junk projects in 90 minutes and 3 to 4 GB of leftover
  Cursor helpers, until memory was turned off. The provider now sets
  `AI_MEMORY_PROVIDER_CHILD`, and `ai-memory hook` does nothing when it is set.
  In the re-run, junk projects stayed at 0 and all 39 consolidations ran once.
- **Fixed: the brief was injected twice into Cursor sessions.** Cursor also
  runs the Claude Code hooks, and ai-memory's dedupe looked for Cursor's
  hooks under `AI_MEMORY_HOME` instead of the user's home. It now checks both.
- **Cursor hooks are partial.** Under `cursor-agent -p`, `beforeSubmitPrompt`
  and `stop` never fire, so ai-memory has no user prompt for Cursor sessions,
  and every Noop turn is its own Cursor session.
- **Review and consolidation tokens are not counted.** The Cursor provider
  uses text output, which reports no usage.

The ai-memory fixes (provider prompt, provider-child guard, Cursor dedupe)
were first local edits in the submodule's working tree. They are now commits
on the fork's `noop` branch (§6).

Left as they are:

- Every `cursor-agent` run leaves a `worker-server` and a
  `typescript-language-server` for about 5 minutes.
- Turning memory off reads the binary stamp from the source tree, so after the
  repository moved, turning it off failed with a raw `ENOENT` in Settings.
- `models.list` gives the Cursor model id `cursor/cursor/auto`, and the Cursor
  driver strips only one prefix, so Cursor rejects it.
- `uninstall` rewrites `~/.cursor/hooks.json` (escaped slashes, mode 600) and
  drops the trailing newline of `~/.cursor/mcp.json`.

## 15. Memory holds no work state, 2026-11-25

Status: implemented, 2026-11-27. The prompt rule is in `core/bots/session-digest.ts` (uncommitted). The code filter is in the ai-memory fork, pushed to its `noop` branch at `2fe2f41c`.

Work state goes stale within hours. Examples are PR numbers and their states,
branch names, commit SHAs, team member names and their assignments, and what a
bot waits for. When a bot saves such state, the next session's brief presents
it as fact, and the bot acts on an old state. Orca's bot instructions forbid
the same thing: work state lives in Orca's items and in GitHub, and the bot
reads it from there before it states it.

Memory is for what helps in any later chat:

- The user's rules, preferences, and decisions.
- Lessons, such as "CI in this repository fails once on a cold cache; run it
  again before you investigate".
- Lasting facts about the machine and the codebases a bot works in.

Work state stays where it is current: git and GitHub, `noop-orch team` and
`noop-orch inbox`, and the chat itself. A bot reads it from there when it
needs it. A lesson drawn from work is memory. The state of that work is not.

Prompts state the rule, and code enforces it. The enforcement is in our
ai-memory fork (`noop` branch, `2fe2f41c`), because Noop is not on the
memory write path. The bot's MCP writes and the review model's writes both
reach the same page-write code in the ai-memory server.

**Layer 1: a deterministic filter at every page write.**
`strip_work_state` (`crates/ai-memory-core/src/work_state.rs`) drops each
body line that holds a work-state token. `Wiki::write_page_inner`,
`apply_batch_inner`, and `approve_auto_improve_proposal` call it before the
file and the database row are written, so both stay the same. It never
returns an error. It covers only the pages that are injected into sessions:
`_rules/`, `procedures/`, `profile/`, and `_slots/`. Session pages are history
and stay as written.

| Token | Rule |
| --- | --- |
| Commit SHA | A lowercase hex word of 7 to 40 characters with at least one digit and one letter. A word after `#` is a color and stays. A UUID line is dropped, because a UUID in these pages is an instance id. |
| GitHub link | A `github.com/<owner>/<repo>/pull`, `issues`, or `commit` URL |
| PR reference | `PR #123`, `PR 123`, `pull/123` |
| Issue reference | `#123` after `issue`, `fixes`, `closes`, or `resolves`, or `owner/repo#123`. A bare `#123` stays, because it is often a color or a rank. |
| Git ref | `refs/heads/…`, `refs/pull/…` |
| Noop id | `dispatch:<id>`, `thread:<id>`, `msg-<8+ hex>` |

The filter drops the whole line, not the token. "PR #123 waits on CI" without
its token would be a broken sentence. The cost is that a real lesson which
cites a PR is lost too. The prompts ask for lessons without such references.

**Layer 2: the review model tags state, and code rejects the tag.** The
review model's proposal schema has a `kind` value `state`. `validate_proposal`
rejects that kind with the reason `work_state`. It also rejects a proposal
whose content layer 1 would remove completely. Rejected candidates go back to
the reviewer as examples to avoid. This layer catches what no pattern can
catch, such as "waiting for the user to confirm".

Auto-improve can no longer write `_slots/current-focus.md`. Every session
start injected that page in full, and its content was work state.

| Writer | Prompt | Code |
| --- | --- | --- |
| The bot, through ai-memory's MCP tools or `noop-orch memory` | `MEMORY_SCOPE_RULE` in every session digest | Layer 1 for MCP page writes. `noop-orch memory` writes Noop's own store and has no filter. |
| ai-memory's review model (§7) | `AUTO_IMPROVE_SYSTEM_PROMPT` in the fork | Layers 1 and 2 |
| Consolidation, profile learning, and checkpoints | None added | Layer 1 |
| Capture, handoffs, and messages | None | None. Raw events are evidence, and a handoff exists to carry work state into the next session. |

Known gaps:

- Frontmatter, the page title, and the L0 abstract are not filtered.
- A page edited on disk outside ai-memory is indexed as written.
- Checkpoint restore and project merge copy content without the filter.
- Pages written before the filter keep their work state until they are
  rewritten.
- `decisions/`, `gotchas/`, and other prefixes are not filtered.

Check after the next supervised dogfood run: the bot's pages and its brief
contain no PR number, SHA, or member name from that run.
