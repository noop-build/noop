// The contract between the native UI's WebAssembly build and the page that embeds it.
//
//   import init, { mount } from "./noop_native.js";
//   await init();
//   mount(host); // host: NoopNativeHost
//
// mount() draws the app on a full-page <canvas> it appends to <body>. Every value crosses
// the boundary as a plain JSON-compatible object (structured, not a JSON string).

/**
 * What the host supports beyond the Agent Protocol core. The web app sets the first four
 * false and leaves the optional ones out; a missing flag counts as false, and the UI hides
 * what an off flag gates.
 */
export interface NoopNativeCapabilities {
  /** `models/list`. */
  modelsList: boolean;
  /** `thread/goal/*`. */
  threadGoal: boolean;
  /** `thread/start` / `turn/start` accept `harnessConfig`. */
  harnessConfig: boolean;
  /** `turn/start` accepts `outputJson`. */
  outputJson: boolean;
  /** `sidebar/update { patch }`: sections, pins, hiding, expansion, archive, read state, renames. */
  sidebarUpdate?: boolean;
  /** `thread/fork` (with `thread/resume` then a retry on failure), then `orchestration/record-lineage`. */
  threadFork?: boolean;
  /** `thread/close`; deleting a chat also calls `bot/forget-threads` and needs `sidebarUpdate`. */
  threadClose?: boolean;
  /** `orchestration/handoff`. */
  handoff?: boolean;
  /** `bot/delete`. */
  botDelete?: boolean;
  /** `NoopNativeHost.appearance` holds the theme; without both, the UI starts light. */
  appearance?: boolean;
  /** `NoopNativeHost.onSidebarChanged` pings when sidebar data changed; without both, no live reloads. */
  sidebarEvents?: boolean;
  /**
   * `SidebarData.teamMessages` holds every message of each team (not only the latest) with
   * `messageId`, `to`, `kind`, `mentions` and `pendingFor`: a Groups row opens the group chat
   * instead of the leader chat. Without it the group chat is read from nothing and stays hidden.
   */
  groupChat?: boolean;
  /** `orchestration/post-to-team { teamId, body, mentions }`: the group chat's composer. */
  teamPost?: boolean;
  /** `orchestration/stop-party { teamId, name }`: Stop on a group member. */
  teamStopParty?: boolean;
  /** `orchestration/add-bots { threadId, botIds }`: "Add bots" in the group chat. */
  teamAddBots?: boolean;
  /** `orchestration/steer-pending-message` / `drop-pending-message { messageId, party }`. */
  teamPendingMessages?: boolean;
  /**
   * `memory/read { target }`, `memory/edit { target, operations }`, `memory/undo { eventId }` and
   * `memory/events { filter }`, with `NoopNativeHost.onMemoryEvent`: "About you", a bot's Memory
   * tab, memory notes in the transcript and memories in the group member card. Without both,
   * every memory surface is hidden.
   */
  memory?: boolean;
  /** `schedule/list {}`, `schedule/save <MessageDraft>` and `schedule/remove { id }`: the Schedules page. */
  schedules?: boolean;
  /**
   * `review/run { harness, accountRef?, modelRef?, target, projectId, projectRoot }`: "Review
   * changes" on a local chat with a project root.
   */
  reviewRun?: boolean;
  /**
   * `review/start { threadId, turnId?, idempotencyKey }`: the inline review in the open chat
   * ("Start a review of the current changes?"; "Review inline in this Codex chat").
   */
  reviewStart?: boolean;
  /** `approval-rules/list {}` and `approval-rules/remove { ruleId }` (each answers every rule): Settings' "Approval rules". */
  approvalRules?: boolean;
  /**
   * The right sidebar's Canvas: the tree of bots, chats, forks and handoffs, the sidebar's
   * "Canvas" row and toggle, and the header's "Open right sidebar". It reads `SidebarData`
   * (`lineage`, `recaps`, `generatingRecapIds`, `projects`, `activeProjectId`, `driverId`, and
   * each chat's `projectId`, `createdAt`, `canvasTitle`, `canvasSummary`, `lastTurnError`);
   * without them it shows the bots and chats with their titles and previews.
   */
  canvas?: boolean;
  /** `thread-recap/sync { requests }` (with `canvas`): a Canvas card's "Refresh recap". */
  recapSync?: boolean;
  // `botEdit` (the bot editor: `bot/templates`, `bot/create`, `bot/update`) is desktop-only: it
  // also needs the list of agents installed on the computer, which this contract does not carry.
  // A web host's flag is ignored. The Bots page itself only reads `SidebarData`.
  // `appearanceWrite` (Settings' theme picker writes Desktop's profile file) and `classicSettings`
  // (Desktop settings that need Electron main, shown as "Open in classic UI") are desktop-only
  // too; a web host's flags are ignored. So is `revealPath` (a Canvas root's "Reveal in Finder"),
  // and so are the `desktop*` flags (Settings sections served by Electron main's desktop bridge).
}

/** An Agent Protocol `ProtocolEvent` (`{ cursor, threadId, event: { type, ... } }`), passed through as is. */
export type ProtocolEvent = Record<string, unknown>;

/** The standard `events/batch` notification params: SSE frames can be passed straight through. */
export interface EventBatch {
  cursor: string;
  events: ProtocolEvent[];
}

export interface SidebarSection {
  id: string;
  name: string;
  collapsed: boolean;
  botIds: string[];
}

export interface SidebarBot {
  botId: string;
  name: string;
  /** ISO time; orders bots without chats. */
  createdAt: string;
  /** Sent as `modelRef` on "New chat with <bot>". */
  modelRef?: string | null;
  /** The bot's harness (`codex`, `claude`, `cursor`, ...): picks slash commands, effort levels and `models/list`. */
  harness?: string | null;
  // Optional `BotRecord` fields the Bots page shows.
  charter?: string;
  intro?: string | null;
  capabilities?: string[];
  recruitable?: boolean;
  /** "user" | "system" | "bot:<botId>". */
  createdBy?: string;
  /** Avatar palette key (`coral`, `mint`, ...). */
  avatar?: string | null;
  color?: string | null;
}

export interface SidebarChat {
  threadId: string;
  botId: string;
  /** One line: the user's title for the thread, else its title, else its preview, else "Chat". */
  title: string;
  /** The latest user or assistant message as one plain line (at most 200 chars), or "". */
  preview: string;
  /** ISO time of the latest activity (the thread's `recencyAt`). */
  activityAt: string;
  /** The chat moved after the user last viewed it. */
  unread: boolean;
  // Optional: without them the sidebar shows no live markers and the attention card is empty.
  /** `status.state` ("idle", "active", "systemError", ...). */
  state?: string;
  /** `status.blockers` ("approval", "userInput", ...). */
  blockers?: string[];
  /** The last turn's status. */
  lastTurnStatus?: string;
  /** A turn is accepted, queued or in progress. */
  openTurn?: boolean;
  /** The thread's own preview; search matches it too. */
  threadPreview?: string;
  accountRef?: string | null;
  turnCount?: number;
  /** The attention card's title for the chat. */
  attentionTitle?: string;
  /** The completed last turn ends with a question. */
  askedQuestion?: boolean;
  /** The last turn has an in-progress ask-the-user tool call. */
  pendingQuestion?: boolean;
  forkedFromThreadId?: string | null;
  // Optional, read by the Canvas (`capabilities.canvas`).
  projectId?: string;
  /** ISO time the thread was created; orders siblings. */
  createdAt?: string;
  /** The failed last turn's error message ("Turn failed: ..."). */
  lastTurnError?: string | null;
  /** The card title without a generated recap (`deriveThreadTitle`); else `title`. */
  canvasTitle?: string;
  /** The card text without a generated recap (`deriveThreadSummary`); else `preview`. */
  canvasSummary?: string;
  /** The thread's own model and effort (the Schedules form's chat line). */
  modelRef?: string | null;
  reasoningEffort?: string | null;
}

/** `orchestration/snapshot` team, the fields the Groups section reads. */
export interface SidebarTeam {
  teamId: string;
  leaderThreadId: string;
  createdAt: string;
  /** ISO time the team ended (the group chat shows "This team has ended."). */
  endedAt?: string | null;
  /** Member-to-member messages are paused until the leader acts. */
  loopHeld?: boolean;
}

/** `orchestration/snapshot` party; member threads are not chats of their own. */
export interface SidebarParty {
  teamId: string;
  role: string;
  threadId?: string | null;
  name: string;
  /** "not started" | "starting" | "working" | "idle" | "stopped" | "failed". */
  status: string;
  agentId: string;
  botId: string;
  createdAt: string;
  // Optional: shown in the group chat's roster.
  temporary?: boolean;
  lastError?: string | null;
  /** ISO time the usage limit resets, or "unknown". */
  limitedUntil?: string | null;
}

export interface SidebarTeamMessage {
  teamId: string;
  from: string;
  body: string;
  sequence: number;
  createdAt: string;
  // Optional, needed by the group chat (`groupChat`).
  messageId?: string;
  /** "leader" | a member name | "team". */
  to?: string;
  /** "message" | "assignment" | "question" | "done" | "decline" | "escalation". */
  kind?: string;
  /** The user's mentions; empty means the leader. */
  mentions?: string[];
  /** Parties it has not reached yet. */
  pendingFor?: string[];
}

/**
 * Everything the bot sidebar shows. `chats` must already leave out closed, archived and
 * team-member threads and threads whose bot is not in `bots`. The UI groups the bots:
 * Pinned, then `sections` in order, then the rest; it hides `hiddenBotIds`.
 */
export interface SidebarData {
  sections: SidebarSection[];
  pinnedBotIds: string[];
  hiddenBotIds: string[];
  expandedBotIds: string[];
  bots: SidebarBot[];
  chats: SidebarChat[];
  // Optional: the rest of the daemon's sidebar state, teams and generated titles.
  /** Thread id → ISO time it was archived ("Show archived" and the archived page). */
  archivedThreadIds?: Record<string, string>;
  /** Thread id → ISO time the user last viewed it. */
  lastViewedAt?: Record<string, string>;
  /** Thread id → the user's chat rename. */
  threadTitles?: Record<string, string>;
  /** Team id → the user's group rename. */
  groupTitles?: Record<string, string>;
  teams?: SidebarTeam[];
  parties?: SidebarParty[];
  /** The latest message of each team; every message when `capabilities.groupChat` is on. */
  teamMessages?: SidebarTeamMessage[];
  /** Team id → generated group title. */
  groupAutoTitles?: Record<string, string>;
  /** Bot folders that could not be read (`bot/list` problems), warned about on the Bots page. */
  botProblems?: { botId: string; path: string; error: string }[];
  // Optional, read by the Canvas (`capabilities.canvas`).
  /** Thread id → its generated recap (`thread-recap/snapshot` `recaps`). */
  recaps?: Record<string, { title: string; recap: string; source?: string; milestoneKey?: string }>;
  /** Threads whose recap is being generated. */
  generatingRecapIds?: string[];
  /** Thread id → how it came to be (`orchestration/snapshot` `lineage`). */
  lineage?: Record<string, { parentThreadId: string | null; relation: string; forkedFromThreadId?: string | null }>;
  /** Projects that name chats without a bot; `cloud://` roots always get a Canvas root. */
  projects?: { projectId: string; root: string; displayName: string }[];
  activeProjectId?: string | null;
  /** The harness shown for a chat the Canvas cannot attribute (default `codex`). */
  driverId?: string | null;
}

export interface NoopNativeHost {
  readonly capabilities: NoopNativeCapabilities;

  /**
   * One Agent Protocol JSON-RPC call. Resolves with its `result`, rejects (an Error) with the
   * JSON-RPC error. The UI calls: `thread/read`, `events/read` (`metadataOnly: true`),
   * `thread/start` (`botId`, `modelRef`, `idempotencyKey`), `turn/start`, `approval/respond`,
   * `turn/steer`, `turn/interrupt`, `user-input/respond`, and when the capability is on
   * `models/list`, `thread/goal/set` / `thread/goal/clear`, `sidebar/update`, `thread/fork`,
   * `thread/resume`, `orchestration/snapshot`, `orchestration/record-lineage`, `thread/close`,
   * `bot/forget-threads`, `orchestration/handoff`, `bot/delete`, `review/start`,
   * `approval-rules/list` / `approval-rules/remove` and `thread-recap/sync`.
   */
  request(method: string, params: unknown): Promise<unknown>;

  /**
   * Streams `threadId`'s events after `cursor` (from the start when null). Call `onBatch` per
   * delivery, in order; call `onEnd` once with a reason when the stream ends for good, then
   * neither callback again. Returns `stop`; after `stop()` returns, call neither callback.
   */
  watchThread(
    threadId: string,
    cursor: string | null,
    onBatch: (batch: EventBatch) => void,
    onEnd: (reason: string) => void,
  ): () => void;

  loadSidebar(): Promise<SidebarData>;

  /** The user clicked "Switch to classic UI": show the classic UI. */
  switchToClassic(): void;

  /** The web app's theme, read once at mount (with `capabilities.appearance`). */
  readonly appearance?: { theme: 'light' | 'warm' | 'dark' | 'dim' };

  /**
   * Calls `onChange` (with a reason, e.g. a notification name) whenever sidebar data changed;
   * the UI then calls `loadSidebar()` once per burst. With `capabilities.sidebarEvents`.
   * Returns an unsubscribe the UI never calls: it subscribes once, for the page's lifetime.
   */
  onSidebarChanged?(onChange: (reason: string) => void): () => void;
  /**
   * Calls `onEvent` with every memory write (a `MemoryEvent`: `{ id, ts, layer, botId, by, op,
   * before, after, threadId?, undoOf? }`). With `capabilities.memory`. Returns an unsubscribe
   * the UI never calls.
   */
  onMemoryEvent?(onEvent: (event: Record<string, unknown>) => void): () => void;
}

export default function init(moduleOrPath?: unknown): Promise<unknown>;
export function mount(host: NoopNativeHost): void;
