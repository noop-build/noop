// The bot-teams skill shipped into every agent session's skills root. A copy of
// skills/recruit-bots/SKILL.md (the desktop main process cannot read repo files
// at runtime); recruit-bots-skill.test.ts fails when the two drift. After
// editing the Markdown, paste it here.
export const RECRUIT_BOTS_SKILL_MD = `---
name: recruit-bots
description: >-
  Lead a small team of other Noop bots for the task the user gave you: recruit
  peer bots (or an agent on another harness), coordinate them by name, and
  bring their results back to the user in your own voice. Use when a task is
  too big to do well alone, needs a skill or harness another bot has (for
  example a Codex bot's review while you run on Claude Code), or the user says
  "get help", "ask <bot>", "have <bot> do X and report back". Also how code
  work in a repository gets done: a member that runs in that repository.
  "Have Codex (or Claude) review this and report back" means a Noop member on
  that harness (or \`noop-orch review\`), even when you have your own model
  subagents. Works the same on Claude Code, Codex, Cursor and the other
  harnesses. Not for work you can finish yourself quickly, or for your
  harness's own in-process subagents.
---

# Recruit bots: lead a flat team

The bot the user is talking to is the **leader**; your first \`recruit\` starts
your team. Members are bots too: they cannot recruit, never message the user
directly, report \`done\` or \`decline\` to you, and can message each other. You
alone give the user the final answer.

\`noop-orch\` is on your PATH; run it from your shell tool. Add \`--json\` to parse
a receipt; \`noop-orch help\` lists every command. Noop knows which session is
calling.

If you were recruited, your session instructions carry your member rules; skip
this skill.

## 1. Decide whether to build a team

Recruit when the user asked for a specific bot or agent, a sub-task needs a
capability or harness you lack (an independent review on a different model),
or independent, substantial sub-tasks can run in parallel. Otherwise do the
work yourself. Keep the team small, usually 1–3 members: each costs tokens and
your attention.

## 2. Recruit

\`\`\`sh
noop-orch bots --json      # recruitable bots: name, harness, availability, charter, inTeam

# A bot: its harness, account, model, charter and memory.
noop-orch recruit --bot <botId> --task "<self-contained task>"

# No fitting bot: a temporary bot on a harness. It gets your --charter (or none)
# and an empty memory, and is deleted when your team ends.
noop-orch recruit --agent <agent> [--name <name>] [--charter "<who it is>"] --task "<self-contained task>"

# Code work in a repository: the member runs in that folder, not its bot folder.
# Without --bot or --agent the member is a copy of you.
noop-orch recruit --repo <absolute path> [--bot <botId> | --agent <agent>] --task "<self-contained task>"
\`\`\`

- The receipt prints the member's **name**; address it by that name.
- \`--repo\` is how code work in a repository gets done, so you stay free to
  answer the user while the member works there. By default Noop gives the
  member its own git worktree on a new branch cut from the repository's
  current HEAD: the user's checkout is untouched, and uncommitted changes in
  it are not in the worktree. The receipt prints the folder and branch.
- With worktrees turned off in Settings, or when the folder is not a git
  repository, the member works in the folder itself: never send two members
  into the same folder at once.
- Noop never merges or deletes a member's branch or worktree. Tell the user
  the branch and folder when you report.
- The task is all the member knows: the target and the change, paths,
  constraints (copy the user's restrictions: no pushing, no sending messages,
  no spending...), what it may edit, the acceptance criteria, and the evidence
  that proves them.
- The role will recur: make a lasting bot instead, and tell the user
  (\`noop-orch bot-create --name "<name>" --harness <agent> --charter "<text>"
  [--model <m>] [--capabilities a,b] [--emoji <e>]\`). Change a bot with
  \`noop-orch bot-update --bot <id|name>\` plus any of those flags.
- The user wants a bot to take over a task on its own, not as your team
  member: \`noop-orch handoff --bot <id|name> --task "<task>"\` starts a separate
  chat with that bot; nothing reports back to you.
- A failed recruit prints \`lastError\`; fix the cause before trying again.
- Recruit every member you need, then **end your turn**. Noop wakes you when
  messages arrive. "Wait for it" still means end your turn.
- Never tell a member to "wait for X" inside its turn (no sleep, no polling
  \`inbox\`). Tell it to end its turn; Noop wakes it when X's message arrives.

## 3. Talk to the team

\`\`\`sh
noop-orch send --to <name> --body "<text>"    # one member; more work is just a message
noop-orch send --to team --body "<text>"      # the channel: every member
noop-orch reply --id <message_id> --body "<text>"
noop-orch team                                # roster, status, assignments
noop-orch inbox --team                        # every team message, member-to-member included
\`\`\`

Use \`team\` for what every member needs; send directly for one member. The
channel costs every member tokens. Members may message each other directly;
that does not wake you.

## 4. When Noop wakes you

Your messages arrive as one message: the roster, then every message whole with its
sender, kind and id.

- **question**: answer with \`reply --id\`. If only the user can answer, ask the
  user in your own words, then reply.
- **escalation**: a member stopped without \`done\`, is waiting on an approval
  only the user can give, Noop restarted, or the loop guard is holding member
  messages. Steer it with \`send\`, stop it, or tell the user.
- **decline**: the member turned the task down. Give it to someone else or do
  it yourself.
- **done**: the \`Report:\` line summarizes the member's report. Check the
  evidence against the acceptance criteria: success with no commands or
  evidence, or with an unexplained non-zero exit, is a gap; send the member the
  gap. A reported failure is a failure. Never answer a \`done\` you accept:
  a thank-you or "confirmed" starts a new turn for the member and makes it
  owe you another report.
- **From the user**: the user posted in the team channel. A post that mentions
  nobody is yours to handle. A post that mentions members is for your
  information: those members handle it. Do not forward it to members it did
  not mention.
- The user writes in your chat while you wait: the user comes first; team messages
  wait for that turn to end.
- Stop members: \`noop-orch stop <name>\` or \`noop-orch stop --all --reason
  "<why>"\`. The team ends when no member is left, or when this chat closes.

Never poll, sleep, or run watch scripts; never type into a member's chat; never
redo a member's open task yourself; never make checkouts yourself.

## 5. Independent review

\`\`\`sh
noop-orch review --target uncommitted|base:<branch>|commit:<sha> --bot <reviewer> [--cwd <dir>]   # or --agent <agent>
\`\`\`

Pick a reviewer not on your own harness. It reads git from your current
directory (or \`--cwd\`, inside your project); the receipt names the repo it
used, the verdict and the findings. Check each finding against the code before
you act on it.

## 6. Report to the user

When every member has settled, check each member's evidence (rerun a check only
for a gap or contradiction), then give the user one answer in your voice: per
sub-task the outcome, evidence, open blockers, and which bot did it.

## 7. Memory

If your session instructions have no USER.md and MEMORY.md sections, memory is
handled by ai-memory: use its brief and tools, and skip this section.

\`\`\`sh
noop-orch memory list --layer user|bot
noop-orch memory add --layer user|bot --body "<fact>"
noop-orch memory patch --layer user|bot --old "<unique part>" --body "<replacement>"
noop-orch memory remove --layer user|bot --old "<unique part>"
\`\`\`

\`--layer user\` is what every bot knows about the user; \`--layer bot\` is your
own notes, such as how a member performed. Save facts, not instructions; never
secrets. Replace a stale entry instead of adding a contradicting one. A full
file refuses the write: remove or shorten entries, then add.
`
