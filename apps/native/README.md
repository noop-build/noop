# Noop native UI (experimental)

An experimental native client written in Rust on [GPUI](https://crates.io/crates/gpui).
It lives next to the TypeScript UI and does not replace it.

One UI codebase runs as a desktop binary and as WebAssembly in a browser. The UI talks
only to a `Host` (`crates/noop_client/src/host.rs`): Agent Protocol requests, a thread's
event batches, the sidebar in one normalized shape (`SidebarData`), and "switch to classic UI".

- `crates/noop_client`: the `Host` trait and `DaemonHost` (native): JSON-RPC to the
  `noop app-server` daemon over its unix socket (JSONL), daemon `events/watch` for thread
  events, and the sidebar from `sidebar/get` + `bot/list` + `orchestration/snapshot` +
  `thread/list` + `thread/read`. Its `switch_to_classic` exits with code 75, which the
  Electron side takes as "show the classic window again". It hand-writes the few Agent
  Protocol and daemon types it reads.
- `packages/noop-ui/native` (crate `noop_ui`, outside this workspace, used by path): the native
  counterpart of the TS `noop-ui` library. It holds the reusable components and the pure UI models
  they need: theme, controls, dialog shell, scrollbars, icons and marks, Markdown and code, the
  transcript's and composer's parts, team command cards, and the transcript, composer, approval,
  notice, attention, sidebar, group chat, bots, memory and turn rail models. Paths below that start
  with `noop_ui/` are in `packages/noop-ui/native/`; see its README.
- `crates/noop_app`: the GPUI app "Noop (native, experimental)". On wasm32, `JsHost`
  (`src/js_host.rs`) wraps the JS object the page passes to `mount(host)`; the interface is
  `web/noop-native-host.d.ts`. Fonts follow the TS stack (`tailwind.css` `--font-sans` /
  `--font-mono`, no bundled font): on macOS the UI uses Inter or Geist when installed, else the
  system UI font, and mono uses `.AppleSystemUIFontMonospaced` (SF Mono). Elsewhere, and on
  wasm32, IBM Plex Sans and Lilex (SIL OFL 1.1, `assets/fonts`) are bundled; in the browser,
  CJK and emoji come from system fonts.
  - the four Desktop themes (`light`, `warm`, `dark`, `dim`; `noop_ui/src/theme.rs`, values from the TS
    `tailwind.css`), read once at start from `$NOOP_HOME/config/desktop-appearance.json` when
    `capabilities.appearance` is on (light otherwise), per-chat accents (`chat-accent.ts`),
    Lucide icons and the harness marks from `apps/desktop/assets/agent-icons` (a coloured
    initial for harnesses without one), all embedded (`noop_ui/src/assets.rs`);
  - a bot sidebar ported from `BotSidebar` (model in `noop_ui/src/sidebar.rs`, view in
    `src/sidebar_view.rs`): Pinned, Groups (teams from `orchestration/snapshot`), your sections,
    Unassigned; search (Cmd/Ctrl+K, Esc clears) over bot names, chat titles and previews; live
    running / approval / waiting markers and unread dots, refreshed from `sidebar_changes` pings
    (daemon) and a 2.5 s poll while another chat runs; recap titles and accent dots. Context
    menus and hover buttons: new / rename / move / delete section, collapse others, move bot to
    a section, pin / unpin, mark read / unread, rename chat, archive / unarchive (a running chat
    asks first and interrupts its turn), delete chat, fork, copy ids, hide bot, delete bot (after
    the TS confirmation), and an "Archived" page grouped by bot. Changes go through
    `sidebar/update { patch }`, applied locally first. Each mutating action has its own
    capability flag (`sidebarUpdate`, `threadFork`, `threadClose`, `botDelete`); with them off
    the sidebar is read-only. With `sidebarUpdate` bots drag between Pinned, sections and
    Unassigned (before or after a row; "Pin here" while Pinned is empty) and section headers drag
    to reorder sections, sending the same `sidebar/update` patches as TS. "More unreads" jumps to
    unread rows scrolled out of view; "Reveal active chat" (next to Settings) scrolls to the open
    chat. The list is a GPUI virtual list (`gpui::list`, one row per header, bot, section or chat
    group): only visible rows render and lay out, so scrolling and divider drags stay cheap on a
    large profile. It is built from `sidebar/get`, `bot/list`,
    `orchestration/snapshot`, `thread/list` and one `thread/read` per thread (8 in flight),
    because no daemon method returns thread summaries in bulk;
  - a header with the bot chip, fork, close and "Hand off" to a child agent
    (`orchestration/handoff`, Cmd/Ctrl+Enter submits), an empty state with the attention card
    (`attention-summary.ts`, `noop_ui/src/attention.rs`), an assistant message hover bar (copy, fork from
    here, hand off from here, per-turn token usage), copy on user messages and code blocks.
    Copies go through the platform clipboard;
  - "New chat with <bot>" (`thread/start` with `botId` and the bot's model);
  - a live transcript ported from the TS chat UI (`noop_ui/src/transcript.rs` is the model:
    `groupTurnSegments`, run sentences, `buildTurnFoldLayout`, `describeTurnWorkingStatus`,
    `describeTurnError`, edit-file and task-list extraction; `src/transcript_view.rs` draws it from the parts in `noop_ui/src/transcript_view.rs`).
    One list row per turn: a settled turn folds its work behind "Worked for ..." and keeps the
    answers, steers, plans and collaboration visible; a running turn shows a live status bar;
    activity groups, tool rows with their details, diff cards, task lists, web hits and turn
    error cards open and close as in the TS UI. Reasoning shows only its bold header or
    "Thinking…". The list follows the tail until you scroll up;
  - request cards ported from `ApprovalCard` / `UserInputCard` (`noop_ui/src/approval_model.rs`): every
    choice, rule choices ("In this project" / "In all projects"), "Other" (deny with your text;
    Enter sends, Esc closes), Copy for commands, details filled in from the turn's items, and
    `user-input/respond` with options, multi-select and free text. Rule-answered approvals show a
    marker in the transcript. With "Auto-accept edits" or "Full access" the composer answers
    approvals itself, as `resolveAutoApprovalChoiceId` does;
  - `warning.raised` toasts deduped as in `notice-model.ts` (`noop_ui/src/notice_model.rs`), the retry
    banner, "Lost connection to the local runtime." when a watch ends (a `runtime-restarted` end
    re-reads the thread and watches again, as the TS `onEnded` does), and "Retry turn" / "Retry";
  - a composer ported from `UnifiedComposer` (`src/chat.rs`, model in `noop_ui/src/composer_model.rs`):
    Enter sends, Shift+Enter is a new line, Esc stops the running turn when the draft is empty,
    sending while a turn runs steers or queues (Cmd/Ctrl+Enter does the other one,
    Cmd/Ctrl+Shift+Enter steers the queue head), a prompt queue (steer or send now, edit, remove,
    drag by the grip to reorder, and a "More actions" menu with Edit message, Move up / down and
    Cancel queuing), slash commands with a popup (Up/Down/Tab/Enter/Esc), Plan and
    Goal modes (Shift+Tab toggles Plan; Goal needs `capabilities.threadGoal`), a model and effort
    picker from `models/list` (needs `capabilities.modelsList` and a bot `harness`), permission
    modes, a context ring, Up/Down history recall, and attachments (desktop only: file picker and
    pasted images). Composer preferences live where the TS app keeps them: in the browser the
    permission mode in localStorage under the web app's key; on desktop the follow-up behaviour and
    the model picked per agent under the TS localStorage keys in `$NOOP_HOME/config/native-ui.json`
    (effort and permission mode stay in memory, as in Desktop);
  - the group chat ported from `GroupChatView` / `TeamComposer` / `TeamComposerNotices` (model in
    `noop_ui/src/group_model.rs`, view in `src/group_view.rs`): a Groups row opens the team's channel
    (needs `capabilities.groupChat`) with the roster (status, hover profile, Stop a member:
    `teamStopParty`), "Add bots" (`teamAddBots`), every team message with author, kind, targets
    and "Not delivered yet", the members' live activity, and the composer with `@mentions`
    (`teamPost`: `orchestration/post-to-team`). A chat of a running team shows the crew pill
    ("N members", opens the group) and its undelivered team messages above the composer, with
    Steer and Delete (`teamPendingMessages`). Clicking a member opens its chat;
  - the Bots page (`BotsPage`; click "Bots" in the sidebar) and the bot editor
    (`BotEditorDialog`; model in `noop_ui/src/bots_model.rs`, view in `src/bots_view.rs`): cards, a
    profile view, the Recruitable switch, delete, and New / Edit bot with templates, avatar
    palettes, charter, intro, agent, model, capabilities, recruitable and connectors, validated
    and saved as in TS (`bot/create`, `bot/update` with only the changed fields). The sidebar's
    "New bot", "New bot in section" and "Edit bot" open the same editor. Everything that writes
    needs `capabilities.botEdit` (desktop only: the agents offered are `managedAgentIds`);
  - Settings (`DesktopSettings`, `src/settings_view.rs`; the sidebar's Settings row or
    Cmd/Ctrl+,), laid out like the TS page: a category nav (General, Account, Agents, Connectors,
    Bots & memory, Permissions, Vault, Mobile; a row on narrow windows) and one category's
    sections at a time: theme (`appearanceWrite`: edits only `theme` in `desktop-appearance.json`),
    "Native UI (experimental)" as a switch that is on (turning it off is "Switch to classic UI"),
    "Messages while an agent works" (desktop), approval rules (`approvalRules`:
    `approval-rules/list` / `remove`), Bots & memory (its Memory and worktree switches go to
    main through the desktop bridge: `desktop:set-memory-enabled`, `desktop:set-worker-worktrees`),
    "Agent accounts" through the desktop bridge (below; `desktopAccounts`, `src/accounts_view.rs`,
    model in `src/accounts_model.rs`), and, with `classicSettings`, the other sections that need
    the Electron main process as rows with "Open in classic UI". Without the desktop bridge, a profile whose onboarding is
    not complete opens a page with only "Open in classic UI" (`Host::onboarding_completed`) and onboarding state is never
    written; with the bridge, onboarding runs natively (below);
  - "Switch to classic UI" in the header (`Host::switch_to_classic`);
  - the right sidebar (`RightSidebar`, `src/right_sidebar_view.rs`; widths in
    `src/sidebar_resize.rs` from `sidebar-resize.ts`): Canvas and Browser tabs, the open / close
    toggle in the header and the sidebar toolbar, the wide toggle, and a divider drag that redraws
    from a draft width and saves on release (`noop.desktop.right-sidebar-width.v1`, tab under
    `noop.desktop.right-sidebar-tab.v1`). The left sidebar's divider works the same way
    (`noop.desktop.left-sidebar-width.v1`, double-click for the default width). The Canvas (`CanvasTreePane`; model in
    `src/canvas_model.rs` from `canvas-tree-model.ts`) draws every group and conversation as a
    tree with handoff and fork edges, All / Current scope, filter, pan, wheel zoom, fit, focus,
    and the card actions: open, recap refresh (`thread-recap/sync`, `capabilities.recapSync`),
    fork, hand off, close, new chat and reveal folder (`bot/folder`, `capabilities.revealPath`,
    desktop only). It needs `capabilities.canvas`. The Browser tab needs Electron and shows only
    "Open in classic UI" (`classicSettings`);
  - SPIKE, the Browser tab docked (`capabilities.desktopBrowserDock`, on with the desktop bridge;
    `src/browser_dock.rs`): the tab body stays empty and the native UI sends
    `desktop/invoke desktop:native-browser-dock [{ visible, x, y, width, height, active }]` (the body's
    screen rectangle in points, top-left origin; `active`: the native window is key) whenever it changes.
    Main (`apps/desktop/src/core/native-browser-dock.ts`) shows a frameless window with only
    `BrowserPane` (`?view=browser-dock`) at that rectangle, floating while either window is key;
  - the sidebar's Canvas / Schedules rows (the chat view has no entry) and its bottom toolbar: Settings, a Help
    menu (Keyboard Shortcuts, Agent Setup & Appearance, Product Tour with the bridge or else Open in
    classic UI, Docs, GitHub; links open with the platform opener, `window.open` on the web),
    the account button (with the bridge), Reveal active chat, Assign to agent and the Canvas toggle.
  - bot avatars move as in `BotAvatar`: a hover bounce, a pulse while the bot's chat runs and the
    rotating ring on the selected running row (sidebar rows, the header chip, group chat live rows,
    the bot editor); reduced motion keeps them still (`noop_ui/src/assets.rs`);
  - dictation in the composer (macOS desktop): the microphone button sends
    `--toggle-transcription` to the Handy app (`/Applications/Handy.app`), which records and pastes
    the text; the button is disabled when Handy is not installed.
  Shared pieces: `noop_ui/src/controls.rs` (the TS `ui/*` controls: Button variants and sizes, toggle
  group, switch, alert, at CSS sizes under the window zoom), `noop_ui/src/dialog.rs` (the dialog
  shell; `src/dialog.rs` routes Esc), `noop_ui/src/locale_format.rs` (dates as `toLocale*String`
  prints them), `noop_ui/src/code_view.rs` (Markdown and code blocks; `src/code_view.rs` handles
  their links), `src/composer_view.rs` (the composer's view, with parts from
  `noop_ui/src/composer_view.rs`),
  `src/shell_view.rs` (loading / failure pages and notices from `DesktopApp`),
  `src/vault_card_view.rs` (Save to Vault cards after a turn) and `noop_ui/src/team_command.rs`
  (`noop-orch` team command cards).
  `src/bin/snapshot.rs` drives the same view headless and writes PNGs and stats.

## Desktop bridge

Some Settings live in the Electron main process (agent accounts and sign-in, default models,
agent runtime and coding agents; later connectors, skills, vault, updates, mobile). Complexity admission: the
user's explicit acceptance criterion is parity with the TS UI, and these features cannot pass
without a channel to Electron main, so the native child gets one.

While the native child runs, Desktop's main process (`apps/desktop/src/core/native-ui-bridge.ts`,
wired in `main.ts` next to `NativeUiLauncher`) listens on a unix socket next to the app-server
socket (`desktop-bridge-<hash>.sock` beside `app-server-<hash>.sock`, mode 0600, removed when the
child stops) and passes it as `noop_native --desktop-socket PATH`. The protocol is JSONL
JSON-RPC 2.0 with no handshake:

- request `desktop/invoke { channel, args }`: runs the same `ipcMain.handle` handler body the
  renderer reaches through `ipcRenderer.invoke(channel, ...args)`, and answers its result, or an
  error with the handler's message. Only an allow-list of channels is served
  (`NATIVE_UI_BRIDGE_CHANNELS`); anything else is refused. The bridge never offers more than the
  renderer already has.
- notification `desktop/event { channel, payload }`: the main → renderer events the ported
  sections need (`NATIVE_UI_BRIDGE_EVENTS`), forwarded from `webContents.send`.

`DaemonHost::with_desktop_socket` connects it; `Host::desktop_invoke` and `Host::desktop_events`
expose it. Each ported feature group has its own capability flag, off by default and on only
while the bridge is connected (`Capabilities::set_desktop_bridge`); the wasm `JsHost` forces them
off. One task reads the bridge's events for every section. Ported today:
- Agent accounts (`desktopAccounts`: Codex, Claude Code, GitHub Copilot CLI and OpenCode, with the
  same copy, forms, menus, device login, OAuth code entry, usage rings and errors as TS);
- Default models (`desktopModels`: model and effort per harness, efforts narrowed by
  `desktop:models-list`; a saved model drops the composer's remembered pick for that harness);
- Supported coding agents (`desktopAgents`: the title counts, Scan, search, Installed / All, the
  manage switches, sign-in status lines, Sign in / Cancel / Add API key / Check again);
- Agent runtime (`desktopRuntime`: coordinator line, "Default coordinator driver", and the Help
  menu's "Restart Agent Runtime", after which the sidebar loads again);
- Connectors (`desktopConnectors`: the `desktop:mcp-servers:*` channels; Yours / In your agents,
  the server page with sign-in, launch, agents, workspaces and Advanced blocks, Add a connector
  with the catalog and paste parsing, Move / Copy / Move all; `src/connectors_model.rs`,
  `src/connectors_view.rs`);
- Unified Skills (`desktopSkills`: title count, Sync, filter, owners and symlink badges);
- Updates (`desktopUpdates`: the section and the Help menu's "Check for Updates");
- Mobile (`desktopMobile`: listener, Pair a phone with the QR code and countdown, Copy pairing
  code, paired devices and Remove);
- Vault (`desktopVault`: the Vault dialog with categories, search, the editor per kind, Always
  allowed / Revoke, Copy saved value and Remove). Main lists items the way it does for the
  renderer: no passwords, TOTP keys, card numbers or env values. Values typed in the editor go
  only into `desktop:vault-save`'s argument (`src/vault_model.rs`).
- Onboarding and Product Tour (`desktopOnboarding`: `DesktopOnboarding` with the theme cards,
  the local agent probe, the manage switches and the memory switch, finished through
  `desktop:complete-onboarding`; a profile whose onboarding is complete never sees it, and the
  native UI never marks it incomplete. `ProductTour` with its five steps, spotlight, nudges and
  `desktop:complete-tour`; Help → Product Tour opens it again. The Settings theme picker writes
  through `desktop:set-appearance-theme`; `src/onboarding_view.rs`, `src/product_tour.rs`);
- Account (`desktopAuth`: the sidebar account button, the Account page with Sign in / Sign out,
  and the Codex "continue on another account" banner; `src/account_view.rs`);
- Desktop project (`desktopWorkspace`: the selected project's uncommitted file count on the empty
  state, and `ensureProject` + project select when a chat opens; `src/project_view.rs`). Canvas
  and sidebar harness icons follow main's account lists while the bridge is connected.
- Smaller channels: `desktop:get-capabilities`, `desktop:reveal-chat-file` (Connectors' "Reveal in Finder" for an agent config
  file), `desktop:get-file-access-prompted` / `desktop:open-full-disk-access-settings` and
  the `desktop:file-access-prompted` event (the Full Disk Access tip), `desktop:vault-cards` /
  `desktop:vault-dismiss-card` and the `desktop:vault-cards-changed` event (Save to Vault cards), `desktop:select-workspace` /
  `desktop:workspace-git-status` / `desktop:bots-ensure-project` (the desktop project).
Skills, Updates, Mobile and Vault views are in `src/desktop_sections_view.rs`.
The model and state rules are in `src/platform_model.rs`, the views in `src/platform_view.rs`.
Keys, tokens, codes and secrets go only into the call's arguments and are never logged.

`web-dev/desktop-bridge-fixture.mjs SOCKET LOG` is a fake main for headless snapshots: canned,
made-up statuses, events after actions, and a request log with key, token and code arguments,
connector header and env values, pasted text and Vault secrets redacted. `FIXTURE_APPEARANCE`
points it at a temporary `desktop-appearance.json` (never a real profile), `FIXTURE_LOGIN`
turns sign-in on, and `FIXTURE_CODEX_EXTRA` adds Codex accounts for the banner. Pass the same socket to
`noop_native_snapshot --desktop-socket`; script steps `{"call": "bridge.<name>", ...}`
(`src/bridge_script.rs`) drive the sections above.

Toolchain: Rust 1.100.0 (`rust-toolchain.toml`).

## Build output

The repository pins no output folder. Pass one with `CARGO_TARGET_DIR` (and `trunk --dist`).
The commands below use `~/Library/Caches/agent-builds/noop-native/`, the folder
`noop native-ui` looks in by default:

```sh
export CARGO_TARGET_DIR=~/Library/Caches/agent-builds/noop-native/target
```

## Run (desktop)

```sh
cargo build --release -p noop_app --bin noop_native
noop native-ui        # experimental; NOOP_NATIVE_UI_BIN overrides the binary path
```

`noop native-ui` starts the NOOP_HOME daemon if needed and runs
`$CARGO_TARGET_DIR/release/noop_native --socket <daemon socket>`. You can also run the
binary yourself: `NOOP_HOME=... noop_native [--socket PATH] [--desktop-socket PATH]` (the daemon
must be running; `--desktop-socket` is the Desktop bridge, passed only by Desktop's launcher).

## Headless snapshot

```sh
cargo build --release -p noop_app --features snapshot --bin noop_native_snapshot
NOOP_HOME=~/.noop-profiles/dev $CARGO_TARGET_DIR/release/noop_native_snapshot --out DIR \
  [--no-sidebar] [--expand-bot BOT_ID] \
  [--thread ID [--expand-first-command]] \
  [--thread-file THREAD_JSON] [--reveal-item ITEM_ID] [--expand-all] \
  [--new-chat-bot BOT_ID --type-file PROMPT_FILE] \
  [--inject-event EVENT_JSON] \
  [--wait SECS] [--until-turn-complete] [--mid-every SECS] [--click-classic] \
  [--fixture-host HOST_JSON] [--script SCRIPT_JSON] [--theme light|warm|dark|dim] \
  [--prefs-read-only] [--desktop-socket PATH]
```

`--prefs-read-only` keeps UI preferences (`native-ui.json`) in memory, so a run on a real profile
writes nothing there.

`--fixture-host` answers requests from a JSON file (`capabilities`, `responses` by method, an
optional `{"$error": "..."}` answer, an optional `sidebar` and `agentIds`, and an optional
`appearanceFile` path the theme and onboarding state are read from and written to) instead of the daemon,
with or without `--thread-file`.
`--script` runs steps after the chat is open: `type`, `key` (a GPUI keystroke such as
`shift-tab`), `snap` (PNG name), `record` (composer state into `stats.json`), `wait` (also
advances the headless clock by the time waited, so UI timers fire),
`waitUntil` (`running`, `idle`, `queueEmpty`, `queue>=N`, `turns>=N`, `turnsTerminal>=N`,
`lastTurn:STATUS`), `inject` (an event file) and `call` (UI actions such as `retryLast`,
`openOther`, `picker`, `permission`, `editQueued`, `attachFile`, `action` for a sidebar action,
`acceptConfirm`, `cancelConfirm`, `clearSelection`, `openHandoff`, `submitHandoff`, `openUsage`,
`theme`; group chat: `openGroup`, `focusGroup`, `setGroupText`, `pickMention`, `postToTeam`,
`stopParty`, `openAddBots`, `pickAddBot`, `addBots`, `openThread`, `steerPending`; bots:
`openBots`, `newBot`, `editBot`, `focusBotField`, `setBotForm`, `saveBot`, `closeBotEditor`,
`deleteBotFromPage`; feedback and requests: `feedback`, `respondApproval`; memory: `startMemory`,
`openMemory`, `memoryDraft`, `memoryAdd`, `memoryEdit`, `memorySaveEdit`, `memoryRemove`,
`memoryUndo`, `noteUndo`; schedules: `openSchedules`, `newSchedule`, `editSchedule`,
`setScheduleForm`, `saveSchedule`, `toggleSchedule`, `deleteSchedule`, `startBotThread`; review:
`openReview`, `setReview`, `startReview`, `reviewInline`; settings: `openSettings`,
`settingsTheme`, `settingsFollowUp`, `removeApprovalRule`, `checkOnboarding`, `setDefaultModel`,
`selectDriver`, `scanAgents`, `toggleManaged`, `agentsShowAll`, `agentSignIn`, `agentCheckAgain`,
`openAgentKey`, `saveAgentKey`, `closeAgentKey`, `restartRuntime`; right sidebar:
`selectThread` (opens a chat without marking it viewed), `rightOpen`, `rightTab`, `canvasScope`,
`canvasFit`, `canvasFocus`, `canvasZoom`, `canvasFilter`, `refreshRecap`, `revealGroup`,
`handoffFor`, `closeThreadId`; `botName` and `$myBot` name a bot the script itself
created and fail the run when it is missing), `click`, `rightClick` or `move` at `[x, y]` (logical pixels),
`scroll` `[x, y, dy]` (a wheel scroll), `drag` `[x1, y1, x2, y2]` (with `"hold": true` the
button stays down until a `release` `[x, y]` step), `timedDrag` `[x1, y1, x2, y2]` (`steps`,
default 60, and `label`: one mouse move per step, each followed by a frame, with frame time
stats in `stats.json`), `timedScroll` `[x, y, dy]` (`steps`, `label`: one wheel scroll per step,
with the same frame stats). `--theme NAME`
applies a Desktop theme before the first frame. Copies go to `stats.json`,
never to the system clipboard. `stats.json` also lists every host request.

In order, it loads the sidebar (`sidebar.png`), opens `--thread` (`thread.png`) and opens
its first command row with output (`expanded.png`); `--thread-file` instead shows a saved
`thread/read` result with no daemon. `--expand-all` unfolds every turn and opens every group
and row, `--reveal-item` opens and scrolls to one item. Next it starts a chat on `--new-chat-bot`, types
the file into the composer and presses Enter (`typed.png`), and applies one protocol event to
the open thread without sending it to the daemon (`injected.png`). It then streams until the
wait runs out or the new turn finishes, and writes `final.png`, `mid-N.png` and `stats.json`.
The stats cover sidebar load time and row counts, event counts, per-event apply time,
per-batch frame time, token usage, and a check of the assistant text against a fresh `thread/read`.
`--click-classic` then clicks "Switch to classic UI"; the process exits with code 75.

`noop_transcript_scan` (same feature) checks the transcript against real data, read-only:
`scan --out DIR [--save-all]` reads every thread and writes `coverage.json` (per item type and
nested variant: count and how many fell back to `Unknown`) and raw thread JSON under
`DIR/threads/`; `structure --thread-file F [--now-ms MS]` prints each turn's segments, titles
and fold state, the same JSON a TS script can compute with the TS model for a parity diff.

`noop_group_scan --out FILE` (same feature) compares, read-only, what the group chat shows for
every team of the daemon (parties and their status, each message's author, kind, targets,
grouping and pending line) with the `GroupChatView` rules applied separately to the raw
`orchestration/snapshot`, and exits non-zero on a difference.

## Web

```sh
cd crates/noop_app
T=~/Library/Caches/dev.trunkrs.trunk   # Trunk's tool cache; --offline downloads nothing
PATH=$T/wasm-bindgen-0.2.130:$T/wasm-opt-version_131/bin:$PATH \
  trunk build --release --offline --dist ~/Library/Caches/agent-builds/noop-native/dist-web
```

The release build uses the `wasm-release` cargo profile (`opt-level = "z"`, LTO, one codegen
unit, no debug info) and `wasm-opt -Oz`. Output: `noop_native.js` and `noop_native_bg.wasm`.
An embedding page does `import init, { mount } from "./noop_native.js"; await init(); mount(host);`.
The app draws on a full-page canvas that the GPUI web platform appends to `<body>`; the view
also writes its state to `window.__noopNativeStats` on every render.

## Web dev harness (verification only, not product code)

`web-dev/serve.mjs` serves the web build on 127.0.0.1 and bridges the page to a local daemon
(HTTP POST for requests, SSE for thread watches); `web-dev/dev-host.js` implements the `.d.ts`
on top of it. Every bridge call needs the random token in the printed URL and the page's own
origin. Node built-ins only.

```sh
NOOP_HOME=~/.noop-profiles/dev node web-dev/serve.mjs   # prints http://127.0.0.1:PORT/?t=TOKEN
```

Page query options for the dev host: `&theme=dark` passes a host theme (`appearance`), and
`&caps=teamPost` turns on optional capability flags (`groupChat` is on unless `&caps=-groupChat`).
The bridge forwards only the read and chat methods it lists, so team posts and bot edits fail there.

`serve.mjs --fixture DIR` serves DIR's files at `/fixture/NAME`; the page query `&fixture=NAME`
then makes the dev host answer every request from that JSON file (`capabilities`, `responses` by
method, `sidebar`) and play `stream: { threadId, batches: [{ delayMs, cursor, events }] }` to the
watch of that thread, with no daemon calls. Requests go to `window.__fixtureRequests`.
