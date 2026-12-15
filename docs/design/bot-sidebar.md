# Bot-driven sidebar: bots and chats, no workspace folders

Status: design, revised 2026-11-30; implemented. Builds on
[`bot-messaging.md`](bot-messaging.md) (every chat is a bot; a leader recruits
a flat team) and [`unified-memory.md`](unified-memory.md).

Noop is an AI agent harness desktop app, and this redefines its left sidebar.
Most agent desktop apps (Codex, Claude Code, Cursor) organise the sidebar
around folders: projects at the top, threads underneath. Noop drops that. The
sidebar is organised around **bots** (who you are working with) and their
**chats** (conversations), grouped by **sections** the user makes. Folders
become a property of a bot, not a navigation level.

The design combines two references:

- **Grok Bot** (the shape): one row per bot with avatar, name and the last
  message; user-made sections; an "Unassigned" bucket; bot context menu with
  Pin, Move to, Mark as Unread, New window, Rename Bot, Copy conversation ID,
  Hide from sidebar, Delete; a "More unreads" jump pill.
- **Claude desktop Code tab** (the housekeeping): user-made groups/sections,
  pinning, unread state, collapse, archive and unarchive of sessions, an
  archived view, search.

What Noop adds on top of both: **a bot has many chats**, and **a chat that
recruits team members becomes a group chat** in its own Groups section
([`bot-messaging.md`](bot-messaging.md) §8.3).

## 1. Sidebar layout

```
[🔍]                                   [+ New bot]
Pinned
  🔴 stemina          Opus 5.5 已经在 vertile-lan…   ●
Groups
  🟣🛡⚙ Bot sidebar design   reviewer: two findings…    ← one row per team
Medical                                         ▾
  🟠 chemistry        按你的 tutoring ledger…        ●
  🟠 MD               能看到。ACER 报名页面…
▾ 🟣 noop-desktop     Finder 里已经打开了…            ← bot expanded
      💬 Chat                                          ← created with the bot
      💬 Bot sidebar design                     2m     ← leads the group above
      ＋ New chat
agentic                                      7  ▸   ← collapsed, shows count
Unassigned                                      ▾
  ⚪ Browser          两个 Claude Code 审查会话…
                         [↓ More unreads]
──────────────────────────────────────────────
🗄 Archived (12)                                  ← archived chats view
👤 Alex Chen                                  [⊞]
```

### 1.1 Levels

| Level | What it is | Shown as |
| --- | --- | --- |
| **Pinned** | Bots the user pinned | Fixed block at the top, no header menu |
| **Groups** | Every team, as a group chat | Fixed block below Pinned, shown when there is at least one group |
| **Section** | A user-made group of bots (`Medical`, `agentic`) | Header row: name, unread/bot count when collapsed, chevron |
| **Unassigned** | Bots in no section | Last section, always present when non-empty, cannot be renamed or deleted |
| **Bot** | A bot (`bot.json`) | Avatar, name, last message across its chats, unread dot, running state |
| **Chat** | A thread of that bot | Title, relative time, state line (Running / Approval required) |
| **Group** | A team: a leader chat and the members it recruited or the user added | Clustered avatars (three at most, then "+N"), the group title (the user's rename from the row's **Rename** menu item, else a title generated from the team messages, else the party names joined, leader first), the last team message |

A bot is in exactly one place: Pinned, one section, or Unassigned.

### 1.2 Bot row behaviour

- **Click** opens the bot's most recent open chat (Grok Bot behaviour, so a
  one-chat bot feels like Grok Bot).
- **Chevron** (or click on an already-selected bot) expands its chat list.
  Expanded state is remembered per bot. A bot with one chat shows no chevron.
- The preview line is the last message of its most recent chat. The unread dot
  is on when any of its chats is unread.
- Running or waiting-for-approval in any chat (including its team members)
  shows as a small spinner/amber dot on the avatar, so collapsed bots still
  signal work.

## 2. Actions

### 2.1 Header

- **Search** (`⌘K`): filters bots and chats by bot name, chat title and last
  message; matching chats force their bot open. Archived chats are included,
  marked "Archived". A section whose name matches shows all of its bots.
- **Navigation rows** under the search field: Agent Chat and Canvas only.
  There is no Bots row and no Projects row.
- **Bots heading** above the list: click it to open the Bots page (every bot,
  hidden ones included).
- **New section** (folder icon) and **+ New bot** (opens the bot editor, §3.1)
  sit at the right of the Bots heading.

### 2.2 Section header menu

| Action | Behaviour |
| --- | --- |
| Collapse / expand | Click the header. Collapsed shows the bot count, or the unread count when > 0 |
| Rename section | Inline edit |
| New bot in section | Bot editor with this section preselected |
| Move up / Move down | Reorder sections (drag and drop does the same) |
| Collapse all others | Collapses every section except this one |
| Delete section | Its bots move to Unassigned; the bots are not deleted |

**New section** lives in the bot row's "Move to" submenu ("New section…") and
in the sidebar's empty-area context menu.

### 2.3 Bot row menu (Grok Bot's set, adapted)

| Action | Behaviour |
| --- | --- |
| New chat | Starts a new chat of this bot (also the `＋` on hover) |
| Pin / Unpin | Moves the bot to / from Pinned |
| Move to ▸ | Sections list, Unassigned, "New section…" |
| Mark as Unread / Read | Applies to its most recent chat / all its chats |
| Edit bot | Bot editor: name, avatar, charter, harness, account, model, labels |
| Memory | Opens the bot's memory panel (`MemoryPanel`) |
| Copy bot ID | |
| Hide from sidebar | Hides the bot; it stays in the Bots page and search. Unhide from there |
| Delete bot | Confirm; deletes the bot and its chats |

### 2.4 Chat row menu

| Action | Behaviour |
| --- | --- |
| Rename | Overrides the harness/recap title |
| Mark as Unread / Read | |
| Archive | Hides the chat from the sidebar (§2.5) |
| Fork | Existing fork; the fork keeps the bot |
| Copy conversation ID | |
| Delete | Confirm; closes the thread and removes it from the archive too |

A group row has: Open leader chat, Copy team ID. A group has no archive of
its own: it follows its leader chat, and so do its members' chats. A member's
chat opens from the group's member list, where Stop member also lives.

### 2.5 Archive

- **Archive a chat**: the chat leaves the sidebar and appears in **Archived**.
  If it is running, archiving asks first and then interrupts the turn and
  stops its team members (the existing close cascade, `handleThreadClosed`).
- **Archived view**: the bottom "Archived (n)" entry opens a list in the main
  pane, grouped by bot, newest first, with Unarchive and Delete per row and a
  search box. Unarchive puts the chat back under its bot.
- A bot whose chats are all archived stays in the sidebar. Clicking it starts
  a fresh "Chat".
- "Archive all chats" on a bot is the same action applied to each chat.

### 2.6 Unread

A chat is unread when it has agent output newer than the last time the user
viewed it. Opening the chat clears it. The "More unreads ↓/↑" pill appears
when unread bots are scrolled out of view and jumps to the next one.

### 2.7 Drag and drop

Bots can be dragged between Pinned, sections and Unassigned. Sections can be
dragged to reorder. Chats cannot be dragged to another bot (a chat's bot is
fixed, its memory and harness depend on it).

## 3. Flows

### 3.1 New bot (replaces "Add workspace")

`+ New bot` → bot editor: name, avatar, charter, harness, account/model,
labels → save → `bots.create` → the first chat "Chat" is started with that
`botId` → it is selected. The bot lands in the section the editor was opened
from, else Unassigned. There is no folder field.

### 3.2 New chat

Bot row `＋` / "New chat" → `thread/start` with `botId` in the bot's folder →
selected. Harness, account and model come from the bot when set, otherwise
the current composer selection.

### 3.3 Recruit

Unchanged in core (`noop-orch recruit`, see `bot-messaging.md`). The team
appears as a row in Groups. The member's thread never appears in the
recruited bot's own chat list; the recruited bot learns through its
bot memory only.

## 4. Folders without a folder-oriented sidebar

Agents still need a working directory. "Project" stays as internal plumbing
(runtime catalog in `core/workspace-controller.ts`) and
disappears from the UI. The user never picks a project folder. The only chat
that runs outside its bot's folder is a member recruited to work in a
repository (see "Repository work" below).

- **Bot folder.** Every bot uses its own folder
  `<NOOP_HOME>/bots/<id>/workspace`, created on first use. There is no folder
  setting, so no bot ever asks for a directory.
- **Chat folder.** Every chat the user opens runs in its bot's folder: main
  registers the folder in the runtime catalog on demand and starts the thread
  with that `projectId`. The renderer cannot pick another folder.
- **Repository work.** Code work in a repository does not happen in the chat
  the user is talking to. That chat runs
  `noop-orch recruit --repo <absolute path> --task <text>` and ends its turn,
  so it stays free to answer. The member is a chat of a bot like any other
  (with no `--bot` or `--agent`, a copy of the recruiting bot: same charter,
  memory, harness, account and model) whose working directory is the
  repository, so the harness also reads that repository's own instructions.
  It reports `done` to the chat that recruited it.
  - By default the member gets its own git worktree:
    `<NOOP_HOME>/worktrees/<repo name>/<botId>-<random>` on the new branch
    `noop/<botId>-<random>`, cut from the repository's current `HEAD`. The
    user's checkout is untouched; uncommitted changes in it are not in the
    worktree.
  - The setting "Worktrees for repository work" (Settings → Bots & memory, on
    by default) turns this off. Then, and when the folder is not a git
    repository, the member works in the folder itself. Nothing stops two
    members from working in the same folder at once; the recruit-bots skill
    tells the leader not to do that.
  - Noop never merges or deletes a member's branch or worktree. The receipt
    and the member's report name them.
  - There is no list of repositories. The bot takes the path from the user or
    from its memory, and asks when it cannot tell.
- **Not a jail.** The bot folder is only the working directory. The bot can
  reach the rest of the machine, subject to its harness's own permission
  model.
- **Where the folder shows.** Nowhere in the chat chrome: not in the sidebar
  and not in the chat header. The product is organized around bots, not
  folders. When a member works in a repository, the leader's answer names the
  branch and folder, which is where the user learns them.
- **Team members** recruited without `--repo` run in their own bot folder,
  like any other chat of that bot. A temporary member bot gets its own folder
  the same way.

## 5. Data model

### 5.1 Existing pieces, reused

| Concept | Backed by | Change |
| --- | --- | --- |
| Bot | `<NOOP_HOME>/bots/<id>/bot.json` (`core/bots/bot-store.ts`) | None. There is no folder field on a bot |
| Chat | Agent thread + `thread-bots.json` (`core/bots/bot-service.ts`) | None; a thread with no bot is not listed |
| Chat folder | `thread.projectId` | None |
| Team member | A team party with a `threadId` (`teams.json`) | None; shown in its group under Groups, not nested under a bot |

### 5.2 New: sidebar state

One file, `<state>/sidebar.v1.json`, owned by main, read/written over IPC
(`sidebar.get`, `sidebar.update`) and pushed to the renderer on change:

```jsonc
{
  "sections": [
    { "id": "sec-medical", "name": "Medical", "collapsed": false, "botIds": ["bot-chemistry", "bot-md"] }
  ],
  "pinnedBotIds": ["bot-stemina"],
  "hiddenBotIds": [],
  "expandedBotIds": ["bot-noop-desktop"],
  "archivedThreadIds": { "thr_123": "2026-11-20T03:00:00Z" },
  "lastViewedAt": { "thr_456": "2026-11-20T02:58:00Z" },
  "threadTitles": { "thr_789": "Bot sidebar design" }
}
```

- Section order is array order; bot order inside a section is `botIds` order;
  Unassigned is every visible bot not pinned and not in a section, ordered by
  latest activity.
- Pinned order is `pinnedBotIds` order.
- Unread = latest agent item time > `lastViewedAt[threadId]`.
- Archived chats are filtered out of the sidebar but their threads stay open
  in the runtime so they can be unarchived and resumed.

### 5.3 Grouping (renderer)

```
for each thread t (not archived):
  if t is a member party's thread    → not listed; its team is a row in Groups
  else if threadBots[t] is a bot     → chat row under threadBots[t]
  else                               → not listed (every chat belongs to a bot)
place each bot (not hidden) in: Pinned | its section | Unassigned
```

### 5.4 Existing data

On first launch every bot is in Unassigned and every existing thread with a bot
appears under it (threads with no bot are not listed).

A bot's chat that still runs in another folder (one from before bots) moves to
the bot's folder at runtime start: its `projectId` becomes the bot's project
and its session resumes there by id (`moveBotThreadsHome` in the daemon). A
chat already in its bot's folder is left alone, and so is a member recruited
with `--repo`: its work folder is recorded on its team record. Threads with no bot are not
moved; their old workspace entries stay in the catalog unlisted, and an entry
whose folder outside `NOOP_HOME` is gone points at
`<NOOP_HOME>/workspaces/<projectId>` instead of being recreated.

## 6. Verification

Slices 1-4 of the original plan (core, sidebar, archived view, app wiring) are
built. To verify a change here, run a supervised real run
(`docs/verification/orchestration-real-run.md`): create a bot in a new
section, chat, add a second chat, recruit a member and check the team appears
under Groups, archive and unarchive a chat, pin and move bots, collapse
sections, restart the app and check the layout persists.

## 7. Open questions (with the default this design takes)

1. **New window** for a bot: needs multi-window support in Desktop. Default:
   leave the menu item out of V1.
2. **Can a chat change its folder?** No. A chat's folder is fixed when it
   starts: its bot's folder, or the work folder of a member recruited with
   `--repo`.
3. **Do recruited members also show under the recruited bot?** Default: no.
4. **Archive vs. close:** archived threads stay open in the runtime. If that
   costs too much memory with many archived chats, archive could close the
   thread and resume it on unarchive. Default: keep open until it is a real
   problem.
5. **Bot ordering inside a section:** manual (drag) as stored. Default: yes;
   Unassigned is by activity.
