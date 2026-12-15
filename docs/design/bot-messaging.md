# Bot messaging: teams that talk by name

Status: design, 2026-11-22; implemented. The core requirement: the user talks
to one leader bot, and the leader recruits peer bots into a flat team. Members
cannot recruit and never message the user; they report to the leader and may
message each other by name. Bots are templates (charter, labels, memory); there
is no default bot.

## 1. Why

Bot-to-bot communication is communication between agent harnesses (Claude Code,
Codex, Cursor, ...). Before 2026-11-22 it ran on an Orca-style engine in
`packages/desktop/src/core/orchestration-coordinator.ts`. Its **transport** fit
local CLI harnesses and worked. Its **semantics** did not fit bot teams, which
is why this design replaced it:

| Before | Problem |
| --- | --- |
| Star topology: every member message is routed to `run:<runId>` (`#send`, `#ask`) | Members cannot talk to each other; there is no team channel ("group chat") |
| Addresses are `dispatch:<id>` (one per task assignment) | A bot is not an endpoint; agents juggle opaque ids instead of names |
| Run / Task / DAG / plan / retry-chain on top of every recruit | A task system the leader has to drive; about 25 CLI commands; most of it never used by bot teams |
| A member gets one message per turn | With more senders, members burn turns reading messages one at a time |

## 2. What other systems do, and what we take

| System | Model | Take |
| --- | --- | --- |
| Orca (current engine) | Central broker, per-session mailbox, CLI on PATH, wake idle sessions with a new turn | **Keep the transport.** It is the only model that works across turn-based local CLI harnesses |
| Claude Code agent teams | Per-teammate mailbox plus a shared task list; teammates message each other by name | **Address by name; members can message each other.** Separate talking from work |
| AutoGen group chat | Shared transcript, a manager picks the next speaker | **A team channel.** The leader is already the manager; no speaker-selection machinery |
| A2A | Networked always-on agent servers, Agent Cards, task states | Not now: our bots are local, on-demand CLIs. Revisit when bots run remotely |
| MCP agent-as-tool | Synchronous call and return | Already covered by `noop-orch review` |
| Blackboard / shared pool (MetaGPT) | Typed artifacts on a shared board | Not now: no pipeline workloads |

## 3. Goals and non-goals

Goals (V1):

1. Inside a team, every party is addressed by name: `leader`, a member name, or
   `team` (the channel).
2. A team channel: one post reaches every other party in the team.
3. Members message each other directly.
4. The agent-facing CLI shrinks to recruiting, messaging, finishing, and stopping.
5. The user can post into the team channel from the app and `@`-mention who
   should handle it: one or more members, or nobody, in which case the leader
   handles it (decided 2026-11-22, §6.1).
6. The user can pull bots into a group from the app: in a bot chat, the user
   adds bots, that chat becomes the leader, and added members start their
   session on their first delivered message (decided 2026-11-23, §8.1).

Non-goals (V1):

- Messaging between bots in different teams or different user chats.
- Interrupting a busy session (messages still wait for the turn to end).
- The user messaging one member directly (the user posts to the channel or
  talks to the leader).
- ACP members (they have no per-session handle).
- A2A, blackboards, task DAGs, plans, retry chains.

## 4. Model

**Naming.** Noop calls these team messages. The engine came from Orca, which
calls them mail, and Noop used that word until 2026-11-25. The mechanism is an
asynchronous API: the broker queues a message and delivers it as a new turn
when the recipient is idle.

**Everyone in a team is a bot.** The leader and every member are bots, and
every bot starts the same way: its harness, account and model, its charter,
the shared USER memory and its own bot memory, the Noop skills. A team adds
only **role rules** on top: the leader may recruit, stop and answer the user;
a member may not recruit and reports `done` to the leader. Role is per team,
not per bot: the same bot can lead one chat and be a member in another.

A member recruited by harness (`recruit --agent codex`) is still a bot: the
broker creates a **temporary bot** for it (`temporary: true` in its bot
record) and it starts like any other bot, with a charter from the leader's
`--charter` or an empty one, the USER memory and an empty bot memory. A
temporary bot is not shown in the user's bot list and is deleted, with its
memory, when its team ends. The leader can make a lasting one with
`bot-create` instead.

**Team.** One per leader thread, created by the first `recruit`, ended when the
leader stops every member or its chat closes. Replaces `OrchestrationRun`
(which was one per objective; a leader could own several).

**Party.** One bot's session in a team, leader included:

```ts
type TeamParty = {
  name: string            // the bot's name, unique in the team; the leader is also reachable as "leader"
  teamId: string
  role: 'leader' | 'member'
  botId: string           // always set: every party is a bot, temporary or lasting
  agentId: DesktopLocalAgentId
  accountRef: string | null
  modelRef: string | null
  threadId: string | null
  projectId: string
  lifecycle: 'starting' | 'live' | 'stopped' | 'failed'  // stored
  status: 'not started' | 'starting' | 'working' | 'idle' | 'stopped' | 'failed'  // derived, never stored
  assignment: string | null  // the task the member owes the leader a report on; null when none
  report: OrchestrationWorkerReport | null  // last `done`
  lastError: string | null
  limitedUntil: string | null  // ISO reset time, or "unknown"; set while the account is over its usage limit (§6.3)
  createdAt: string
  updatedAt: string
}
```

A member party collapses today's Task + Dispatch: it is the session, and its
assignment is just the latest task text it was given (the leader's party has
no assignment). Giving a member more
work is a message, not a new Task.

A party holds two independent facts, each with one owner:

- **Is it running?** Owned by the runtime. `status` is derived: a `live` party
  whose thread has a running turn is `working`, otherwise `idle`; a `live`
  party with no thread yet is `not started`. The coordinator learns turn
  starts and ends from the thread events it already watches; nothing writes
  `working` or `idle` by hand, so a restart needs no status repair.
- **Does it owe the leader a report?** Owned by the team: `assignment`. It is
  created in one place, when a message is appended to the team: a message
  from the leader or the user, addressed to a member directly or mentioning
  it, that is not a question and not a reply to the member's own question,
  becomes the assignment of a member that has none open. `done` and `decline`
  need an open assignment and clear it. Every way of giving a member work
  therefore creates the obligation, including a follow-up the leader sends
  after a `done`.

**Message.**

```ts
type TeamMessage = {
  messageId: string
  sequence: number
  teamId: string
  from: string            // "leader", a member name, or "user" (a channel post from the app)
  to: string              // "leader", a member name, or "team"
  kind: 'message' | 'assignment' | 'question' | 'done' | 'decline' | 'escalation'
  body: string
  replyTo: string | null
  mentions: string[]      // user posts only: the parties @-mentioned to handle it; empty = the leader
  pendingFor: string[]    // recipients not yet delivered to; empty = fully delivered
  createdAt: string
}
```

A channel post has one `pendingFor` entry per other party. Delivery state is
per recipient; there is no separate read flag (delivered = read, see §6).

## 5. Agent-facing CLI

| Command | Who | Does |
| --- | --- | --- |
| `noop-orch bots` | leader | List recruitable bots (name, harness, charter, availability) |
| `noop-orch recruit [--bot <id\|name> \| --agent <harness> [--name <name>] [--charter "<text>"]] [--repo <dir>] --task "<text>"` | leader | Start a member; `--agent` creates a temporary bot (named by `--name`, else `<harness>-<n>`); `--repo` runs it in that repository (its own git worktree unless turned off in Settings), and with `--repo` and no `--bot` or `--agent` the member is a copy of the leader's bot; returns its name |
| `noop-orch team` | anyone in a team | Members, status, current assignment |
| `noop-orch send --to <name>\|team --body "<text>" [--question]` | anyone in a team | Send; `--question` marks it as waiting for an answer |
| `noop-orch reply --id <messageId> --body "<text>"` | anyone | Answer a message, to its sender |
| `noop-orch inbox [--team] [--limit <n>]` | anyone | Show messages delivered to you, newest last; `--team` shows every team message |
| `noop-orch done --outcome succeeded\|failed --report "<report>"` | member | Finish the current assignment (structured report as today) |
| `noop-orch decline --reason "<text>"` | member | Turn the assignment down |
| `noop-orch stop <name>\|--all [--reason]` | leader | Stop members |
| `noop-orch handoff --bot <id\|name> --task "<text>"` | leader | Start a separate chat with that bot; nothing reports back |
| `noop-orch labels [--set a,b]` | any bot chat; `--set` not for members | Noop's label list and the caller bot's labels; `--set` replaces them |
| `noop-orch review ...`, `whoami`, `bot-create`, `bot-update`, `memory ...` | | See `noop-orch help` (`ORCHESTRATION_CLI_HELP` in `core/orchestration-prompts.ts`), the source of truth for commands and flags |

Removed with no replacement: `run-create`, `run-list`, `run-cancel`,
`plan-set`, `plan-show`, `task-create`, `task-list`, `task-update`,
`worker-start`, `worker-list`, `worker-show`, `worker-read`, `worker-stop`,
`check`, `ask`, `--retry-of`, and the 3-failure circuit breaker. A failed
`recruit` returns its error; the leader decides whether to try again.

Rules enforced by the broker:

- The caller is resolved from the session's `NOOP_ORCHESTRATION_HANDLE`, as
  today; names resolve only inside the caller's own team. The bridge drops a
  `--from` flag. A mutating command must also come from the chat's main
  agent, which the shim proves with the harness's native identity
  (`#requireMainAgent`). These rules live in the broker, not in a prompt.
  Orca does the same for its bots: who may write an item, leave a thread, or
  run a read-only command is checked against Orca's own records.
- Only the leader recruits or stops (today's `#assertLeader` rules).
- `done` and `decline` come only from members and go to the leader.
- Members never message the user directly (`--to user` does not exist). The
  user reads the channel, so a member's channel post is visible to the user;
  the leader still gives the user the final answer.
- Agents cannot send as `user`. Only the app posts with `from: "user"`, through
  a desktop IPC call, never through the `noop-orch` bridge.

## 6. Delivery

The transport is today's, generalized from one inbox per thread to many
senders:

- Deliver only to an idle thread; the user's own turn goes first and held messages
  go out as one batch after it (today's `withUserTurn` and
  `handleTurnSettled`).
- **Every recipient gets all its pending messages in one injected turn**, each
  message rendered whole with sender, kind and id. This replaces both the
  leader's wake-line-then-`check` round trip and the member's one message per
  turn. It saves a turn per wake and makes "the leader read the messages inside
  its first turn, so no wake came" impossible to confuse with a lost message.
- A channel post is delivered to every other party, leader included.
- User channel posts follow §6.1.
- A member-to-member message wakes only its recipient. The leader is not woken
  by it, but sees it in the group chat (§8.3) and in `inbox --team`.
- Auto escalations stay: a member turn that ends without `done`, `decline` or
  a pending `--question`, and an approval left unanswered for 30 seconds, each
  send an `escalation` to the leader.
- Delivery failure leaves the message pending; it is retried on that thread's
  next turn settle and on app start (`resume`), as today.

### 6.1 User posts and `@` mentions

Who handles a user post:

| Post | Handlers (woken, act on it) | Leader |
| --- | --- | --- |
| No mention, or `@leader` | the leader | handles it |
| `@<member>` (one or more) | each mentioned member | not woken; the post is added as "for your information" to the leader's next delivered batch, so it knows the user redirected a member |

- Members who are not mentioned do not receive the post. They are not woken,
  and their context is not charged with it. The app shows it in the channel
  for everyone to read.
- A mention must name a current team party; the app only offers valid names
  (§8), and the broker rejects unknown ones.
- **Priority.** A user post is always delivered first: it heads its
  recipient's next batch, ahead of any teammate message. It is never held by the
  loop guard, and it resets the guard. It still waits for a busy recipient's
  turn to end (no interrupt, §3) and does not start a user turn in the leader
  chat.
- In the batch it is marked as coming from the user, with the mention, so
  agents can tell it from teammate messages. It carries the user's authority, the
  same as a message in the leader chat.
- A mentioned member with no open assignment takes the post as its
  assignment (§4), exactly as if the leader had sent it: it works, then reports
  `done` or `decline` to the leader. A mentioned member that already has an
  assignment answers in the channel, and tells the leader with `send` if the
  post changes that assignment. The leader still gives the user the
  final answer for the team's task.

**Loop guard.** Members waking each other can loop without end, and each turn
spends the user's quota (a reproduced failure class: the ai-memory review
self-loop on 2026-11-22 ran unattended at about three runs a minute). So:
after **20 consecutive deliveries between members** with no message from the
leader or the user (in the leader chat or the channel) in between, the broker stops delivering member-to-member
and channel messages, holds them, and wakes the leader with one `escalation` that
says so. Any leader message resets the count. This is the only new mechanism
admitted beyond the goals; the qualifying reason is the immediate quota risk.

### 6.2 Staying quiet: `NO_REPLY`

Many team-message turns need no answer. Examples are a teammate's progress note,
a channel post meant for someone else, and an FYI copy of a user post that
mentions a member. Without a way to stay quiet, the leader writes filler such
as "Noted." into the chat the user reads. Orca solves the same problem with
the same marker (`BOT_QUIET_MARKER` in Orca's `src/shared/bot-quiet-result.ts`).

The rule:

- A turn that Noop started to deliver team messages may end with a final message
  that is exactly `NO_REPLY`. Noop trims whitespace and compares the whole
  message. Noop does not accept other words, markdown, or a status line.
- The app then shows nothing for that agent message. The collapsed "Team
  messages · N" block stays. The sidebar preview skips the message.
- Any other final message is a normal reply, even when it contains
  `NO_REPLY`. Orca first dropped the words that a bot wrote before a trailing
  marker, and then changed to this exact-match rule (Orca PRs #47896 and
  #47962).
- Every surface that shows the message uses the same matcher. Orca missed one
  surface, and its group chat drew the marker as a message (Orca PR #48496).
- A turn that the user starts always gets a reply. Noop does not hide
  `NO_REPLY` in such a turn.
- `NO_REPLY` changes nothing in delivery or escalation. A member with an
  open assignment that ends a turn without `done`, `decline`, or a question
  still escalates. A member with no assignment is not escalated today, so a
  quiet FYI turn needs no new case.

One constant and one pure matcher in `shared/team-message.ts` hold the rule, so
the renderer, the sidebar, and the prompts use the same marker.

### 6.3 Usage limits: hold and resume

A turn that fails because the party's account hit its usage or rate limit
would otherwise count its batch as delivered and lose it. So:

- The driver reports the failure in the turn error: `codex_usage_limit`,
  `codex_rate_limit` or `claude_usage_limit`, with an optional `resetsAt`.
  Codex takes the reset time from its quota windows; Claude takes it from the
  SDK's rejected `rate_limit_event`. Other harnesses give no signal.
- The host passes `{ resetsAt }` to the coordinator. The coordinator puts the
  failed batch back into `pendingFor`, sets the party's `limitedUntil`, and
  delivers nothing to that party while it is set.
- A member with an open assignment sends the leader one `escalation` that
  names the limit and the reset time. A limited leader sends none.
- Delivery resumes when `limitedUntil` passes (a timer, re-armed on app
  start), or when a later turn on that thread succeeds. The second case is
  the only way out when the reset time is unknown.
- Not covered: messages a party took with `inbox` during a turn that then
  failed on a limit.

## 7. Prompts

- `skills/recruit-bots/SKILL.md` switches to the commands above, says members
  are addressed by name, describes the channel ("use `team` for things every
  member needs; send directly for one member; the channel costs every member
  tokens"), and drops the Task DAG section. It also tells the leader that the
  user may post in the channel: an unmentioned post is the leader's to handle,
  and a post that mentions a member reaches the leader for information only.
- Every party's session instructions are its normal bot instructions (the
  session digest: charter and memory, as any bot chat gets) plus the **role
  rules** for its role in this team. There is no separate "worker" prompt
  any more; a temporary bot gets the same digest as a lasting one.
- The member role rules (`buildMemberRoleRules`) gain: your teammates and how to
  reach them (`team`, `send --to <name>`), that `done` still goes only to the
  leader, and that a user post that mentions you is a user instruction: follow
  it, answer it in the channel, and tell the leader if it changes your
  assignment.
- The team roster is included in each delivered batch header, so members never
  need to look names up before replying.
- The leader and member role rules both tell the agent when to stay quiet
  (§6.2). In a turn that only delivered team messages, if nothing needs saying,
  the entire final message is `NO_REPLY`.
- Every bot's session instructions say that memory holds no work state
  ([`memory-ai-memory.md`](memory-ai-memory.md) §15).

## 8. App

A team is shown as a **group chat** (§8.3): a row in the sidebar's Groups
section and a chat view in the main pane with the member list, the team's
messages in order, and a composer that posts to the channel as the user
(`orchestration.postToTeam({ teamId, body, mentions })` IPC). The composer is
the only way the user writes into a team.

Titles: team messages are injected as turns, and harness auto titles (such as the
Claude SDK session summary) would follow it. So when a team is created the
leader chat's title is pinned (its current title, else the first line of its
first prompt), and each member chat is pinned to `<name>: <first line of its
assignment>`. Pins go into the sidebar's user-title store, so auto titles never
replace them and a manual rename still wins. Team-message turns render as a
collapsed "Team messages · N" block, not as user messages.

The composer's `@` mention:

- Typing `@` opens a list of `leader` and the current members: name, harness,
  and status. Typing more filters it by name prefix.
- ↑/↓ move, Enter or Tab picks, Esc closes; clicking an entry picks it. The
  pick becomes a mention chip in the text, and Backspace right after a chip
  removes it whole.
- Entries are bot names; the leader's entry carries a "leader" badge, and
  temporary bots are marked as such.
- Several mentions in one post are allowed. Mentions are sent as the
  structured `mentions` array, not parsed back out of the text, so a literal
  `@` in prose is never a mention.
- A stopped or failed member is listed last, greyed out, with the reason
  ("stopped", "failed: <error>"), and cannot be picked. With no mention the composer shows "Leader
  will handle this" next to the send button; with mentions it shows who will.
- The posted message appears in the log with its mention chips, and the
  mentioned parties' rows show it as pending until delivered.

### 8.1 Adding bots from the app

A team no longer needs a `recruit` to exist. In any bot chat the user can open
"Add bots", pick one or more of their own bots, and confirm
(`orchestration.addBots({ threadId, botIds })` IPC):

- The chat the user is in is the leader. Its team is created on the first add
  (the same team a first `recruit` would create) and reused afterwards.
- The picker lists the user's lasting bots, not temporary ones, minus the
  chat's own bot and current live members. The bot's `recruitable` flag does
  not apply: it limits bots recruiting bots, not the user.
- An added member is registered with no assignment and no session: adding
  costs no tokens. It is listed in the group chat and offered in the `@` list.
- Its session starts on the first message delivered to it, a user post that
  mentions it or a leader `send`, with that batch as its first turn. From then
  on it is an ordinary member.
- The leader learns about new members from the roster in its next batch and
  from `noop-orch team`; nothing else is sent.
- Turns Noop starts for team messages send no model. The App Server runs a
  turn without a model on its thread's recorded model, and applies the test
  model cap to every turn in one place, so a leader chat that only ever runs
  on team messages keeps its model.

### 8.2 Collaboration inside the chat

Added 2026-11-27. These follow Orca's bot conversation, limited to what a
local team needs.

- **Received and sent messages.** A bot's own chat shows them only in short
  form; the group chat is where they are read (§8.3).
- **Undelivered messages.** A team message still pending for the selected
  chat is listed above the composer as "Not delivered yet". **Steer** injects
  that one message into the running turn (`turn/steer`) and marks it
  delivered on success. **Delete** removes this chat from the message's
  recipients, and clears the member's assignment if that message created it.
  The user cannot edit another agent's message.
- **Member requests.** In the leader chat, every pending approval and
  question of a member thread is pinned above the composer with the member's
  name, and the user answers it there. The leader chat's composer stays
  enabled. The 30-second approval escalation to the leader (§6) is unchanged.
  Denying with a free-text reason needs a protocol change and is not built.
- **Usage limit.** A limited party shows "Hit limit · resets <time>" in the
  group chat's member list, and its chat shows that pending messages are held (§6.3).

Not built, each needs a product decision: a confirmation card before a bot
creates a bot (today `bot-create` acts at once), and a
home chat per bot.

### 8.3 Group chat

Added 2026-11-27. Before this, team messages were visible only inside each
bot's own chat: a received batch as rows, and each `noop-orch reply` the bot
ran as a card with no sender avatar. The user saw one side of every exchange
and had to open the other bot's chat for the rest. A team is a conversation
between several bots, so it is shown as one.

- **One group per team.** Every team is a group chat, whoever its members
  are: the user's lasting bots, temporary bots recruited by harness, or
  copies of the leader's own bot. No new state: the group reads the team's
  parties and messages.
- **Sidebar.** A fixed **Groups** section sits below Pinned
  ([`bot-sidebar.md`](bot-sidebar.md) §1). A group row shows the avatars of
  the leader and members clustered together (three at most, then "+N"), the
  group title, and the last team message as "<sender>: <first line>". The
  group title is the user's rename (the row menu's **Rename**), else a title
  the recap model generates from the team messages, else the party names
  joined ("UI Polish, UI Polish-worker", leader first, then members in join
  order).
  A group is listed while its leader chat is open and not archived, also
  after the team has ended. The indented member rows under the leader chat
  are gone; a member's own chat opens from the group's member list.
- **Chat view.** Opening a group shows, in the main pane: the member list
  (avatar, name, leader badge, status, usage limit; Add bots and Stop member
  live here), then every team message in order. A message starts with one
  row: the sender's avatar, name and leader badge, then a chevron and who it
  is for (the recipient of a direct message, or the parties a channel post
  mentions, separated by commas), then the time. The text sits under that
  row, flush with the avatar's left edge. `question`, `done`, `decline` and
  `escalation` carry a label. An `assignment` (the task given with `recruit`) is labelled "Task"
  and its text sits in a bordered card: it is the member's brief, not
  something the leader said in the channel. The user's posts are on the right, with their mentions. A message
  still pending for a recipient says so. The composer at the bottom posts to
  the channel (§6.1); it is disabled once the team has ended.
- **The leader chat stays.** The user gives the task to the leader and reads
  the leader's final answer in the leader's own chat, as before. The group
  chat is where the user watches the bots work together and steps in.
- **A bot's own chat.** A delivered batch is one line, "N team messages",
  with a button that opens the group. The bot's own `send`, `reply`, `done`
  and `decline` calls fold away with the turn's other tool calls; a failed
  one stays visible with its reason. A `recruit` keeps its card.

## 9. State and compatibility

State moves to a new file, `teams.json`, under the orchestration state
directory, holding `teams`, `members`, `messages` and the existing canvas
`lineage` map. The old Run/Task/Dispatch state file is not migrated; it is read
once, only to carry over the canvas `lineage` map. Open Runs from before the
change are dropped (latest-only, per CLAUDE.md).

## 10. Decisions

Decided: the user can post into the team channel and `@`-mention handlers;
unmentioned posts go to the leader (2026-11-22, §6.1).

Decided: every party is a bot; a member recruited by harness is a temporary
bot (2026-11-22, §4).

Decided: the loop-guard limit is 20 (2026-11-23, §6).

Decided: the user adds bots from a bot chat; that chat leads, and members
start on first delivery (2026-11-23, §8.1).

Decided: a team-message turn whose whole final message is `NO_REPLY` shows
nothing (2026-11-25, §6.2).

No open questions remain.

## 11. Verification

Unit tests only where the broker's rules need them: name resolution inside a
team, channel fan-out to every other party, per-recipient pending state, the
loop guard, leader-only recruit and stop, and user-post routing (no mention →
leader; mentions → those members plus a leader FYI; user posts first in the
batch and never held).

Real runs (real tasks only, per CLAUDE.md):

1. **Smoke**, each harness once: `fix-git` through
   `orchestration-real-run.mjs` (leader recruits one member, member `done`,
   leader woken and reports). Updated to the new commands.
2. **Team run**, the first test of what this design adds, and also the
   cross-harness review experiment: a supervised dogfood task on this repository.
   A Claude Code leader recruits an implementer (Claude Code) and a reviewer
   (Codex). The reviewer sends its findings **directly to the implementer**, the
   implementer fixes and answers, and both report `done` to the leader.
   Observe: names used, no `dispatch:` ids, the member-to-member exchange
   happened without the leader relaying, the leader was not woken by it, no
   loop-guard trip, and whether the reviewer caught a real bug the implementer
   missed. During the run the user posts twice in the channel, each with a
   real constraint for the task (for example a file not to touch): once
   `@`-mentioning the implementer, once with no mention. Observe that the
   first reached only the implementer (leader got it for information, the
   reviewer not at all) and was followed, and the second reached only the
   leader, which acted on it. Both were delivered ahead of teammate messages.
3. **Composer**, in the real app: the `@` list shows the leader and live
   members, keyboard and mouse picking work, chips delete whole, and a posted
   message shows its mentions and pending state.
