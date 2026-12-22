# Desktop Package

Electron-based desktop client for Noop's local Agent Runtime.

## Current scope

- Optional browser-based Noop account handoff (`app=desktop`)
- Bots (charter, labels, memory), many chats per bot, and bot teams
- File browsing and local preview processes
- Local Noop App Server with Agent Protocol exposed through typed Electron IPC
- Single-tenant Noop Orchestration Worker using private SQLite state
- User-installed agent CLIs (Claude Code, Codex, Cursor, OpenCode, ...) through their drivers
- No telemetry pipeline

## Scripts
- `pnpm --filter @noop-build/desktop dev`
- `pnpm --filter @noop-build/desktop build`
- `pnpm --filter @noop-build/desktop start`

## Environment

`iac.json#env.metadata.desktop` is the source of truth. Run
`pnpm env:sync` from the repository root to generate `.env.local`,
`.env.staging`, `.env.production`, and the tracked `.env.example`.

Development loads `.env.local` by default. Set
`NOOP_DESKTOP_ENV_VARIANT=staging|production` only for non-packaged
verification. Packaged applications load the validated production config
bundled in signed resources; `iac.json` and source env files are never shipped.

`dev` compiles Electron main/preload once, starts the Desktop-owned Vite
renderer, and launches Electron against that server. Renderer changes use Vite
HMR. Restart `dev` after changing Electron main, preload, or other non-renderer
code.

## `noop app-server` daemon and `noop` CLI

One long-lived `noop app-server` daemon per `NOOP_HOME` owns Noop's business
state: the local runtime host (agent harnesses, the SQLite thread store, the
App Server), the bot layer (bots, thread → bot map, bot folders, USER.md /
MEMORY.md, the sidebar), bot teams (the orchestration coordinator, its
`noop-orch` bridge and the `recruit-bots` skill), thread recaps, reviews,
approval rules and ai-memory's server and per-harness hooks. Noop Desktop and the `noop` CLI are both clients of
it over `unix://~/.noop/run/app-server-<hash of NOOP_HOME>.sock` (mode 0600, JSONL JSON-RPC;
the daemon's own methods are listed in `src/app-server-daemon/protocol.ts`,
everything else is the Agent Protocol; on Windows the socket is the named
pipe `\\.\pipe\noop-app-server-<hash of NOOP_HOME>`). The socket is outside
NOOP_HOME because a unix socket path is capped near 104 bytes. Its log is
`<NOOP_HOME>/run/app-server.log`. The socket is also the daemon's lock on its
`NOOP_HOME`: a daemon binds it before it reads or writes any state, so a
second daemon refuses to start and changes nothing. A socket left by a daemon
that died answers nobody and is replaced by the next one. Because the daemon
is the only process that writes `NOOP_HOME` state, bots and memory
serialize their writes in process, with no lock files.

- Desktop connects at launch and starts the daemon (detached) if none answers;
  a daemon the CLI started, or one left running by a force-quit Desktop, is
  reused. Desktop then configures it with its drivers and signed-in accounts
  (decrypted in Desktop, sent only over the socket, never written to disk)
  and reconfigures it when accounts or projects change. At launch a running
  runtime is kept when it already runs Desktop's config, or when turns are
  running (the new config then applies at the next restart), so relaunching
  never ends a turn. A daemon of another build (`daemon/status` reports it)
  is always replaced, even with turns running, so Desktop and its daemon run
  the same build after an update; `noop exec` does the same when it
  auto-starts. On macOS closing the
  window leaves both running; on Windows and Linux (no tray) closing the last
  window quits Noop. Quitting Noop (Cmd-Q) or installing an update stops the
  daemon (killed if it has not stopped within 15 seconds), and never starts
  one. If the daemon dies, Desktop starts a new one and configures it again. A thread another client starts (`noop exec`, the
  phone, a bot team) appears in the open window right away: the daemon
  announces every new thread (`thread/started`) and Desktop lists the bot's
  folder as a project and reloads its chat list.
- A daemon Desktop started is configured only by Desktop. A daemon nobody
  configured (started by the CLI with no Desktop) runs the
  user's installed harnesses found on PATH. Both launch paths keep local
  chat storage under `$NOOP_HOME/runtime/local-desktop`. Codex and Claude
  Code use separate runtime homes while reusing the local CLI login.
  Cursor, Copilot and Grok store chats under `state/harnesses`. For CLIs
  without dedicated storage settings, Noop redirects the child process's
  home and XDG directories. These CLIs may need a separate sign-in.
  This does not move old chats or control a provider's cloud history.
  The daemon reads the
  memory switch and default-model overlays Desktop saved, so a bot started
  from the CLI gets the same instructions, memory, `recruit-bots` skill and
  `noop-orch` as in Desktop, and its team keeps working after the CLI exits
  (team messages arrive as new turns on the leader's thread).

Run the CLI from the repository after `pnpm install && pnpm build:runtime`:

```sh
pnpm noop <command>                          # from the repository root
node packages/desktop/bin/noop.mjs <command> # from the repository root
```

A global `noop` installed from another Noop distribution runs a different CLI.
Use the Desktop entry above for `bots` and `exec`. From a different directory,
pass the absolute path to `packages/desktop/bin/noop.mjs`.

The packaged app ships the same entry as `Noop.app/Contents/Resources/app.asar/dist/app-server/noop.mjs`;
run it with `ELECTRON_RUN_AS_NODE=1 /Applications/Noop.app/Contents/MacOS/Noop <that path> <command>`
(nothing is put on PATH).

`noop --help --json` (or `noop <command> --help --json`) prints the same help as
a machine-readable catalog for agents: every command with its flags, rules,
stdout/stderr contract, exit codes, examples and, for `exec`, the
`turn/start` options its structured-output flags set.

- `noop app-server` runs the daemon in the foreground on the `NOOP_HOME`
  socket. A second daemon for the same `NOOP_HOME` refuses to start; a socket
  left by a killed daemon is removed. A socket path longer than the OS allows (103 bytes on macOS, 107 on
  Linux) fails with an error naming the limit and the path. SIGINT, SIGTERM
  and `daemon/shutdown` drain the runtime for at most 10 seconds, then the
  daemon exits anyway.
- `noop app-server --listen stdio://` connects stdin and stdout to the
  `NOOP_HOME` daemon (starting it in the background if none runs), like
  `codex app-server proxy`, and exits when stdin closes.
- `noop app-server daemon start|stop|status` manages the background daemon.
  `stop` waits up to 15 seconds. While Noop Desktop runs it starts a new
  daemon right away; quit Desktop to stop it for good.
- `noop app-server generate-json-schema [--out DIR]` prints the Agent Protocol
  JSON schema, or writes `DIR/noop-agent-protocol.schema.json` (the schema is
  bundled, so the packaged CLI has it too).
- `noop exec [--agent <harness> | --bot <id|name>] [-m <model>] [-C <dir>] [--thread-id-file <path>] [--ephemeral] [--json] [--output-schema <file|-> | --output-schema-json <json> | --output-json] [--remote unix://PATH] [PROMPT]`
  runs one turn on the daemon (starting it if needed) and prints the final
  agent message; progress (commands, file edits, tool calls) goes to stderr.
  `--json` prints every event as JSONL instead, ending with the turn's terminal
  `turn.changed`. The prompt comes from stdin when it is omitted or `-`.
  `--bot` runs as that bot (its harness, account, model, instructions and
  memory), in the bot's project and folder. `--bot` excludes `-C` and `--agent`. `-C` must be an existing
  directory. Without `--bot`, the daemon runs the turn on the harness's
  default account. Ctrl-C interrupts the turn (`turn/interrupt`); a second Ctrl-C
  exits at once. A turn that stops for an approval or a question exec cannot
  answer prints one stderr line naming it, is interrupted, and exits 1. `--remote` uses the daemon on another socket (another `NOOP_HOME`'s)
  and never starts one.
- `noop exec resume <THREAD_ID> [PROMPT]` runs another turn on any thread,
  including one Desktop started.
- Structured output (JSON-only mode), for `exec` and `exec resume` (the flags
  apply to the new turn) and with `--agent`, `--bot`, `-m` and `-C`:
  - `--output-schema <file|->`: the final message must be JSON matching this
    JSON Schema. `-` reads the schema from stdin, so the prompt must then be
    an argument.
  - `--output-schema-json '<json>'`: the same with the schema inline (not with
    `--output-schema`). A schema that is not a JSON object is a usage error
    (exit 2) before any turn starts.
  - `--output-json`: the final message must be one JSON value, no schema.
  - `--output-pretty`: indent the printed JSON (default compact).
  - `--output-repair <n>`: follow-up turns on the same thread asking the agent
    to fix an invalid result (default 1, 0 disables).

  The turn is sent with `options.outputJson: true` (and `options.outputSchema`
  for a schema); the runtime enforces it natively where the harness can
  (Codex) and by instruction elsewhere, and annotates the finished turn with
  `turn.structuredOutput` (see `docs/design/structured-output.md`). stdout then
  holds only the final JSON value and a newline: `turn.structuredOutput.value`,
  or, from a runtime that does not set it, the JSON exec extracts and validates
  from the final message itself. Progress and notices stay on stderr. If the
  result is still invalid after the repair turns, exec prints the errors on
  stderr, nothing on stdout, and exits 3; a failed or interrupted turn prints
  nothing on stdout either. With `--json`, stdout stays the event JSONL: the
  constraint and the repair turn still apply, the finished turn's
  `turn.changed` carries `turn.structuredOutput`, and exit 3 still marks an
  invalid result.

  ```sh
  noop exec --agent codex --output-schema schema.json "Is 2+2=4? Set ok."
  echo '{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"]}' \
    | noop exec --output-schema - "Does this repo have tests? Set ok."
  noop exec --output-json "List three colors as a JSON array" | jq .
  ```
- `noop exec --thread-id-file <path>` writes the new or resumed thread id
  followed by a newline before the turn starts. `--ephemeral` closes the
  thread after the last turn, including failures and output repairs. Use it
  on the final resume only, or call `noop threads close <THREAD_ID>` after
  a series of calls. Closing removes the chat from the sidebar and ends its
  team. It does not erase stored data or provider history.
- With `--json`, read each JSONL record's `event`. For Claude, an event with
  `type` equal to `usage.updated` has the latest turn's counts in `usage.last`
  and running counts in `usage.total`. The fields are `inputTokens`,
  `cachedInputTokens`, `cacheWriteInputTokens`, `outputTokens`,
  `reasoningOutputTokens` and `totalTokens`. Sum the first three for all
  Claude input. Read `event.turn.structuredOutput.value` on the completed
  `turn.changed` event when `structuredOutput.ok` is true. A failed turn or
  a reported timeout exits 1 with the reason on stderr. The CLI sets no
  overall deadline. An external timeout can interrupt the CLI with SIGINT.
- `noop bots list|create|update|get|folder|delete` manages the same bots
  Desktop shows. `list --json` returns an array. `create`, `update` and
  `get --bot <id|name>` return a single bot record with `--json`.
  `noop bots folder --bot <id|name>` prints the absolute workspace path.

#### Command hooks

Cursor bots automatically summarize supported shell checks and report changes
in TypeScript errors and inferred types after native edits. The edit hook
uses the project's TypeScript compiler and tsconfig. Both hooks work without
Memory or any setup. They leave other agents and global CLI settings alone.

In workspaces with `data/` and `output/`, Cursor also runs the built-in Fast
review on completed turns. If a supported JSON settlement still conflicts
with the original billing and posting records, Fast asks for a correction
up to twice. Direct writes stay on disk. Fast's own `save()` rejects the
same conflict before writing.

Set `NOOP_RTK=1` when starting Desktop or the `noop` daemon to enable
[RTK](https://github.com/rtk-ai/rtk) for Cursor, Claude Code, Codex, Copilot,
Pi and OpenCode. Noop rewrites supported shell commands before execution.
In Cursor, RTK can shorten independent commands in the same shell request
as Agentic Fast or Preview. Noop keeps Fast, Preview and Agentic Node
output handlers intact and skips RTK rewrites inside pipelines, file
redirects and shell expressions it cannot safely separate.
Packaged builds include RTK OSS. Source runs need `rtk` on `PATH`.
Noop does not run `rtk init` or install global hooks.

RTK is off by default. To change it for the CLI, quit Desktop and stop the
existing daemon with `noop app-server daemon stop`, then start it with
`NOOP_RTK=1 noop app-server daemon start` or omit the variable to disable it.
An existing daemon keeps its startup environment across `noop exec` calls.

Cursor also supports an optional local [Headroom](https://github.com/headroomlabs-ai/headroom)
filter for Shell results on macOS and Linux. From the repository root, run
`sh packages/desktop/scripts/prepare-headroom.sh` once with Python 3.11+ and
venv support. It installs the pinned SDK and tokenizer in
`~/.cache/noop/headroom/0.46.0`. The filter uses that environment directly.
The agent's own Python and PATH stay unchanged.

Set `NOOP_HEADROOM_PROFILE` when starting Desktop or a fresh daemon.
Choose `coding`, `general` or `balanced` to select the corresponding SDK
profile. Leave it unset or use `off` to disable it. For example, with no
running daemon, use `NOOP_HEADROOM_PROFILE=coding noop app-server daemon start`.
The same daemon startup rule as RTK applies.

Only the final stdout of a successful Cursor Shell command is eligible.
Headroom runs locally after the existing command hooks. It can omit details.
Each shortened result includes a command to read its original stdout during
that turn. Noop removes the private output directory when the CLI process
closes. The filter does not proxy model traffic, change provider caching,
or rewrite native Read and Grep results, prompts or prior turns.

Desktop and `noop exec` also load commands from `$NOOP_HOME/config/agent-hooks.json`
at runtime startup. These commands run locally with your permissions and can
see prompts and tool data. Only use commands you trust.

Claude Code, Codex, Cursor Agent, GitHub Copilot CLI, Pi and OpenCode receive
`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`
and `Stop`. All except OpenCode also receive `SessionEnd`. Other agents skip
these commands. Multiple commands can share an event.

Commands read JSON from stdin. Claude Code, Codex, Cursor and Copilot use
their native hook formats and decisions. Pi and OpenCode pass
`hook_event_name`, `session_id`, `cwd` and event fields such as `prompt`,
`tool_name`, `tool_input` and `tool_response`. For those two agents, a
`PreToolUse` command can block a tool by exiting with code 2 and writing a
reason to stderr. They ignore stdout.

#### Claude bot configuration

`bots create` and `bots update` accept `--harness-config <file|->`. Pass a
JSON file or use `-` for stdin. Each update replaces this configuration for
new sessions. Existing sessions retain their original policy.

```sh
echo '{"claude":{"tools":["Read","Grep","Glob"],"allowedTools":["Read"],"permissionMode":"default","settingSources":[]}}' |
  noop bots create --name Reader --harness claude --harness-config - --json
noop bots get --bot Reader --json
noop bots folder --bot Reader
```

`tools` selects built-in tools. `allowedTools` preapproves calls and
`disallowedTools` excludes tools. `additionalDirectories` accepts directory
paths. `permissionMode` accepts `default`, `acceptEdits` or `bypassPermissions`
(the existing default). `settingSources` selects `user`, `project` and `local`
settings. An empty array excludes all three. `settings` accepts a Claude
settings object including `permissions` and `hooks`. Hooks for the same event
run alongside Noop's hooks. Only use trusted configuration, since command
hooks run on the host. Built-in tool selection alone does not restrict MCP
servers or act as a filesystem sandbox.

Exit codes: 0 means the turn ran to completion, not that the task succeeded
(read the final message); 1 failed or cancelled; 130 interrupted; 2 usage
error; 3 the final message was not valid JSON (for the schema) after the
repair turns (JSON-only mode). Headless runs use the harness's own configuration as an interactive run
would: `~/.codex` (AGENTS.md, MCP servers, hooks), `~/.claude`, and so on.

### Headless acceptance suite

`src/cli/headless-acceptance.test.ts` drives the `noop` binary
(`bin/noop.mjs`) as a subprocess against the daemon it starts, in a temporary
`NOOP_HOME` and `HOME` whose PATH holds only fake `cursor-agent` and `pi`
harnesses (no model is called). It covers `app-server daemon start|status|stop`
(single instance, a stale socket after SIGKILL, auto-start from `exec`),
`bots create|list|update|delete`, `exec --bot` (final message on stdout,
progress on stderr, the turn in the bot's folder and project), `--json`,
`exec resume`, stdin prompts, structured output (`--output-schema` and
`--output-schema-json` printing only the JSON, one repair turn, exit 3 when it
stays invalid, a bad schema), a bad `-C`, a failing turn, Ctrl-C (exit 130, the
turn interrupted, no harness left running), a bot recruiting a teammate through
`noop-orch` with the team messages coming back, `--listen stdio://` proxying to a
running daemon (or one it starts), and a turn that stops on a question
(exec interrupts it and exits 1 at once, against an in-process daemon with a
fake runtime). It runs
in about 10 seconds as part of `pnpm --filter @noop-build/desktop test`, or
alone:

```sh
cd packages/desktop && pnpm exec tsx --test src/cli/headless-acceptance.test.ts
```
