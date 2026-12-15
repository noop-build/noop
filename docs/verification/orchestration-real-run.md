# Orchestration real-run standard

This is how a real orchestration run is done in this repo: which agents and
accounts, which task, how to run it, and what to observe. A real run uses real
agent turns in the real app; tests with fake hooks do not count as one.

Any bot chat can lead a team: it recruits members with `noop-orch recruit` and
is that team's leader. Each Noop agent session gets its caller handle in
`NOOP_ORCHESTRATION_HANDLE`, so agents never pass `--from`.

The purpose is to observe Noop's orchestration behavior (does the leader drive
`noop-orch`, do members report, is the leader woken), not to score agents on a
benchmark. Objectives come from real tasks only: Frontier Harness tasks through
the harness script, or supervised dogfood tasks on this repository (see below).
Hand-written toy objectives are not used. Benchmark tasks run through this
harness, not through the benchmark's own runner, because the things observed
here are different.

## Agents and accounts

The default for every real run is Cursor Agent on Auto Cost, for the leader and
every member (see `CLAUDE.md`). Use another harness only when the user asks for
it or the run is about cross-harness behavior.

| Agent | `--account` | `--model` |
| --- | --- | --- |
| Cursor (`cursor`), the default | `agent:cursor` | `auto-smart[optimize_for=cost]` |
| Claude (`claude`) | `claude:claude-local` | `claude/anthropic/claude-sonnet-5-5` |
| Codex (`codex`) | `acct-local-codex` | account default |

A Cursor thread's recorded model may change to `auto` after its first turn.
That comes from the Cursor team's own setting, not from Noop.

Bots have no workspace boundary, so Noop runs every harness with full access:
Claude Code with `bypassPermissions`, Codex with approval policy `never` and the
`danger-full-access` sandbox, Cursor with `--force`, and OpenCode with
`permission: {"*": "allow"}`. None of them should ask. If one does, the request
waits in that chat; the harness does not answer approvals. A member's approval
left unanswered for 30 seconds sends the leader an `escalation`, which fails the
"no escalation" observation.

## Profiles

Test instances run on `NOOP_HOME=~/.noop-profiles/dev`, never on the real
`~/.noop`. A profile is one `NOOP_HOME` root: accounts, runtime state, the
project catalog, skills, MCP registry, rounds, and the Electron user data
(`$NOOP_HOME/electron-user-data`) all live under it. Reuse `dev`: onboarding
state is per profile, so a new profile means walking through onboarding again.
Create another profile only when the test is about first-run or onboarding, or
when a second instance must run at the same time (one profile holds one
instance; each instance also needs its own DevTools port,
`--remote-debugging-port`, and renderer port, `NOOP_DESKTOP_RENDERER_PORT`,
default 5247, `0` picks a free one).

The harness refuses to run unless `NOOP_HOME` is set to a profile other than
`~/.noop`. Use the same `NOOP_HOME` the app was started with.

Cursor signs in with the key in `~/.noop-profiles/.env`: `source` that file in
the shell command that starts the instance, so it inherits `CURSOR_API_KEY`.
Never print the value. `claude:claude-local` and `acct-local-codex` use those
agents' own CLI logins.

To see a profile's recent bot tasks without a running instance, run
`NOOP_HOME=~/.noop-profiles/dev node packages/desktop/scripts/noop-tasks.mjs`
(read-only; `--limit N`, `--bot <id>`, `--json`, `--memory`).

## Rounds

Every harness run is a round in its own fresh folder, so runs never share files
and never write into a source repository:

```text
<botFolder>/real-runs/<task>-<YYYYMMDD-HHMMSS>/
  workspace/   the task's files; the agents work here
  round.json   task, agents, objective, verifier results, observations, final state
```

`<botFolder>` is the folder of the bot passed with `--as-bot` (from
`bots.ensureProject`). The leader chat runs as that bot, in that folder, like
every chat the user opens; the round lives inside it. The round itself makes no
git worktree; a member recruited with `--repo` gets one under
`<NOOP_HOME>/worktrees/` (see "Repository work"). Delete round folders once
their results are recorded.

## Procedure

1. Start the app on the profile with a DevTools port:

   ```bash
   source ~/.noop-profiles/.env
   export NOOP_HOME=~/.noop-profiles/dev
   export NOOP_TEST_MODEL_CAP=luna
   pnpm build:runtime
   cd packages/desktop
   pnpm run build:main
   node scripts/dev.mjs --remote-debugging-port=9339
   ```

   `NOOP_TEST_MODEL_CAP=luna` is required for every test instance. Without it
   a Codex thread started with no model runs on Codex's own default (the
   account's `config.toml`, or Codex's built-in default for device-login
   homes), which is an expensive model such as Sol or Astra. The App Server
   enforces the cap on every `thread/start` and `turn/start`, whichever client
   sent it (the app, a leader, `noop`, or this harness): Codex runs on
   `gpt-6-luna` when no model is given or the model is expensive (Sol, Astra,
   Terra, Opus, Fable), and Claude runs on `haiku` instead of Opus or Fable. A
   turn sent without a model runs on the thread's recorded model, so follow-up
   turns never fall back to the harness default.
   For a Codex account the harness also attaches the `recruit-bots` skill to
   the leader's first turn as an explicit Codex `skill` input (the `SKILL.md`
   the app writes under `$NOOP_HOME/runtime/local-desktop/state/orchestration-skills`),
   so the leader does not have to find the skill on its own.

2. Run the harness in another shell, with the same `NOOP_HOME`:

   ```bash
   export NOOP_HOME=~/.noop-profiles/dev
   cd packages/desktop
   node scripts/orchestration-real-run.mjs \
     --account agent:cursor --as-bot <botId> --model 'auto-smart[optimize_for=cost]' \
     --task <name>
   ```

   `<name>` is a Frontier Harness task (see Tasks). Without `--task`, or with
   `--task random`, the script picks a random downloaded task from `--tier`
   (comma-separated, default `medium`). There is no free-text objective.
   `--bot <botId>` makes the leader recruit that bot instead of a temporary
   one. The script creates the round (see Rounds), runs the task's verifier
   once (it should fail), starts an ordinary chat as the `--as-bot` bot, sends
   the objective as a normal user turn (`turn/start`), prints every state
   change (team, members, team messages, leader and member turns, token usage
   per thread), and ends with the observation checklist, including the task's
   verifier after the run. Exit code 0 means every observation passed.
   `--seconds` defaults to the task's agent timeout plus 300.

3. Check the app's own log for `[orchestration]` lines, record what you
   observed in the task or PR that asked for the run, and delete the round
   folder (the harness prints its path).

## Tasks

Tasks come from the Frontier Harness suite (`benchmarks/README.md`), starting at
the lowest tier that exercises what is being checked: Low first, then Medium,
High, Extra hard. Extra hard runs must not use an expensive model.

The agents run on the host, not in the task's container. The harness does the
setup itself: it copies `/app` out of the task's image (`docker_image` in
`task.toml`) into the round's `workspace/`, rewrites `/app` and
`/tests` in the task's `tests/test_outputs.py` to host paths, and runs it with
`uvx -p 3.13 --with pytest==8.4.1 pytest`. The objective is a fixed
template: have exactly one member do the task, give it `instruction.md`
verbatim (with `/app` rewritten) plus "work only inside that directory", do not
do the task yourself, report the outcome and the evidence.

| Use | Task | Tier | Agent timeout |
| --- | --- | --- | --- |
| Standard | `fix-git` | Low | 15 min |
| Loop needs a longer member than `fix-git` gives | `sqlite-db-truncate` | Medium | 15 min |
| Long-running member | `schemelike-metacircular-eval` | Medium | 40 min |

`prove-plus-comm`, the other Low task, needs Coq on the host and is not set up.

## Supervised dogfood runs on this repository

A second kind of real run gives the leader real work on `noop-desktop` itself:
a branch task this project needs anyway, such as an open risk or a small UI
improvement. Choosing the task, writing the brief, supervising, and reviewing
are done by the orchestrating Claude Code session:

- Before the run: pick a small task with a clear done-condition that touches
  few files, is easy to check, and does not collide with uncommitted work in
  the checkout. Say which task and why. Each task needs the user's go-ahead.
- During the run: watch the leader and member turns (through the app or a
  DevTools probe like the harness's), and stop the run if an agent works outside
  the task, edits unrelated files, or loops.
- After the run: review the diff like any PR (correctness, scope, tests run)
  before anything is kept. Nothing is committed or merged without the user's
  go-ahead.

Never run these in the working checkout. There are two ways to keep the work
away from it.

### Repository work (`recruit --repo`)

This is how the product does code work in a repository, so use it when the run
is about that path. Clone this repository somewhere outside the checkout
(committed state only), start a chat as a bot in the app, and send the task as
the user, naming the clone's absolute path. The leader should run
`noop-orch recruit --repo <clone> --task ...` and end its turn. With the
setting "Worktrees for repository work" on (the default), the member works in
`<NOOP_HOME>/worktrees/<repo name>/<botId>-<hex>` on the branch
`noop/<botId>-<hex>` and commits there; the clone's own checkout stays
untouched. Review `git -C <worktree> diff <base>`. Noop never merges or deletes
the branch or the worktree; remove them once the review is done.

Check, besides the observations below: the receipt names the member, folder
and branch; `git -C <clone> worktree list` shows the worktree; the member's
thread keeps its bot's `projectId` and runs with the worktree as its working
directory; the member chat opens in the app; after a restart the member chat
is still in its work folder.

### Harness clone (`--dogfood`)

```bash
cd <this repository>          # the repository is the current directory's git toplevel
node packages/desktop/scripts/orchestration-real-run.mjs \
  --account agent:cursor --as-bot <botId> --model 'auto-smart[optimize_for=cost]' \
  --dogfood <brief.md>
```

- `<brief.md>` is the task the supervisor wrote, starting with `# <title>`. It
  is the member's task text, verbatim.
- The harness clones the current directory's repository into
  `<botFolder>/real-runs/dogfood-<slug>-<timestamp>/repo` on a new branch
  `noop/dogfood-<slug>` (committed state only; uncommitted changes are not in
  the clone). The leader chat runs as the `--as-bot` bot. This flow does not
  use `recruit --repo`: the member works in the clone from its bot folder.
- The member commits on that branch and does not push. After the run the
  harness prints the commits, diff stat, and status of the clone, and writes
  them to `<roundDir>/round.json`.
- The supervisor reviews `git -C <clone> diff <base>` before anything is kept.
  The clone is not removed automatically; delete it once the review is done.
- `--direct` (with `--dogfood`, without `--team`) has the bot do the task
  itself with no team; it checks that the turn completed and left a commit.
- `--team --implementer-agent <agent> --reviewer-agent <agent>
  --post-mention <role|name> "<constraint>" --post-leader "<constraint>"` runs
  a two-member team (implementer and reviewer) and posts two user messages
  into the team channel once both members are working.

## What to observe

The script prints these as PASS or FAIL.

| Observation | Why it matters |
| --- | --- |
| `leader ran noop-orch recruit` | The `recruit-bots` skill and the leader rules reach the agent, and the CLI is on its `PATH` |
| `member session launched` | Account and model resolution work for that agent |
| `member sent done` | The member rules in the session's instructions are followed; completion is explicit |
| `leader woken by team messages and reported` | Delivery and turn detection work, and the loop closes without polling |
| `no escalation` | No false "member stopped" reports, no unanswered approval |
| `all messages delivered` | Nothing is stuck pending for any party |
| `task verifier passed (after run)` (task mode) | The member did the task |

Team mode (`--team`) adds: names are used and no `dispatch:` ids appear; the
reviewer and the implementer messaged each other directly; the leader was not
woken by member-to-member messages; the loop guard did not trip; both user
posts were made; the `@mention` post reached the mentioned member first in its
batch, reached the leader for information only, and went to nobody else; the
post that mentions nobody reached only the leader.

Also read the member's `done` report: it should be the structured report with
commands and exit codes. Record elapsed time and anything the agents did that
the `recruit-bots` skill or the member rules forbid (polling, the leader doing
the member's task, a member setting labels or recruiting).

Behavior to expect when it comes up: a message the user sends to the leader
while it waits on members runs first, and team messages that arrived meanwhile
follow as one batch. Closing the leader chat stops its live members and ends
the team.
