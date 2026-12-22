import { ChevronRight, Square, UserPlus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  BotRecord,
  MemoryEntry,
  OrchestrationSnapshot,
  Team,
  TeamMessage,
  TeamParty,
} from "@noop-build/agent-runtime-contracts";
import { MessageResponse } from "./ai-elements/message";
import { teamBodyMarkdown } from "../team-message";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "./ui/hover-card";
import { cn } from "../lib/utils";
import { confirmDialog } from "../lib/confirm-dialog";
import { teamSenderName } from "../bot-sidebar-model";
import { ipcErrorMessage } from "../bots-ui-model";
import { formatReset } from "../lib/format-reset";
import { PartyBadges, TeamComposer } from "./TeamComposer";
import { BotAvatar } from "./bots/BotAvatar";

/** A live member can be stopped; the leader never. Asks first. */
export function isStoppableParty(party: TeamParty): boolean {
  return (
    party.role === "member" &&
    party.status !== "stopped" &&
    party.status !== "failed"
  );
}

export async function confirmAndStopParty(
  party: TeamParty,
  stop: (input: { teamId: string; name: string }) => Promise<unknown>,
): Promise<void> {
  if (
    await confirmDialog(`${party.name} stops working and leaves the team.`, {
      title: `Stop ${party.name}?`,
      confirmLabel: "Stop member",
      destructive: true,
    })
  ) {
    await stop({ teamId: party.teamId, name: party.name });
  }
}

function partyStatusLabel(status: TeamParty["status"]) {
  switch (status) {
    case "not started":
      return "Not started";
    case "starting":
      return "Starting";
    case "working":
      return "Running";
    case "idle":
      return "Idle";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
  }
}

/** The leader's status is not shown, unless it hit its usage limit: it leads for as long as the team runs. */
function partyStatusText(party: TeamParty): string | null {
  if (party.limitedUntil) {
    return Number.isNaN(Date.parse(party.limitedUntil))
      ? "Hit limit"
      : `Hit limit · resets ${formatReset(Date.parse(party.limitedUntil) / 1000)}`;
  }
  return party.role === "member" ? partyStatusLabel(party.status) : null;
}

function PartyAvatar({
  party,
  bot,
  size,
  still = false,
  running = false,
}: {
  party: TeamParty;
  bot: BotRecord | null | undefined;
  size: number;
  still?: boolean;
  running?: boolean;
}) {
  return (
    <BotAvatar
      bot={bot ?? { botId: party.botId, harness: party.agentId }}
      size={size}
      still={still}
      running={running}
    />
  );
}

export type AvatarClusterProps = {
  parties: readonly TeamParty[];
  bots: readonly BotRecord[];
  size: number;
  max?: number;
  /** The colour of the surface the cluster sits on, so the overlap reads as a gap. */
  ringClassName?: string;
};

/** Overlapping avatars of the leader and members: at most `max`, then "+N". */
export function AvatarCluster({
  parties,
  bots,
  size,
  max = 3,
  ringClassName = "ucu:ring-background",
}: AvatarClusterProps) {
  const shown = parties.slice(0, max);
  const extra = parties.length - shown.length;
  return (
    <span className="ucu:inline-flex ucu:shrink-0 ucu:items-center" aria-hidden="true">
      {shown.map((party, index) => (
        <span
          key={party.name}
          className={cn(
            "ucu:relative ucu:inline-flex ucu:rounded-[30%] ucu:ring-2",
            ringClassName,
            index > 0 && "ucu:-ml-2",
          )}
          style={{ zIndex: shown.length - index }}
        >
          <PartyAvatar
            party={party}
            bot={bots.find((b) => b.botId === party.botId)}
            size={size}
          />
        </span>
      ))}
      {extra > 0 ? (
        <span className="ucu:-ml-1 ucu:rounded-full ucu:bg-muted ucu:px-1 ucu:text-[10px] ucu:font-medium ucu:text-muted-foreground ucu:tabular-nums">
          +{extra}
        </span>
      ) : null}
    </span>
  );
}

/** Consecutive messages from one sender within this span share one avatar and name. */
const GROUP_SPAN_MS = 2 * 60_000;

const KIND_LABEL: Partial<Record<TeamMessage["kind"], string>> = {
  assignment: "Task",
  question: "Question",
  done: "Done",
  decline: "Decline",
  escalation: "Escalation",
};

function formatTime(iso: string) {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Calls `onEntries` with a bot's memory entries now and whenever they change; returns an unsubscribe. */
export type SubscribeBotMemory = (
  botId: string,
  onEntries: (entries: MemoryEntry[]) => void,
) => () => void;

export type GroupChatViewProps = {
  team: Team;
  title: string;
  snapshot: OrchestrationSnapshot;
  /** The user's bots. */
  bots: readonly BotRecord[];
  /** threadId → botId of each chat. */
  threadBots: Readonly<Record<string, string>>;
  /** threadId → what that thread's running turn is doing now. A working party without an entry shows "Working". */
  liveActivity?: Readonly<Record<string, string>>;
  /** The party profile card shows the bot's newest memories when set. Keep it referentially stable. */
  subscribeBotMemory?: SubscribeBotMemory;
  onOpenThread: (threadId: string) => void;
  onPostToTeam: (input: {
    teamId: string;
    body: string;
    mentions: string[];
  }) => Promise<unknown>;
  onStopParty: (input: { teamId: string; name: string }) => Promise<unknown>;
  onAddBots: (input: {
    threadId: string;
    botIds: string[];
  }) => Promise<unknown>;
};

/** One team as a group chat: who is in it, every team message in order, and a channel composer. */
export function GroupChatView({
  team,
  title,
  snapshot,
  bots,
  threadBots,
  liveActivity = {},
  subscribeBotMemory,
  onOpenThread,
  onPostToTeam,
  onStopParty,
  onAddBots,
}: GroupChatViewProps) {
  const parties = snapshot.parties
    .filter((p) => p.teamId === team.teamId)
    .sort((a, b) =>
      a.role === b.role
        ? a.createdAt.localeCompare(b.createdAt)
        : a.role === "leader"
          ? -1
          : 1,
    );
  const messages = snapshot.messages
    .filter((m) => m.teamId === team.teamId)
    .sort((a, b) => a.sequence - b.sequence);
  const ended = team.endedAt !== null;
  const workingParties = parties.filter((p) => p.status === "working");
  const [statusError, setStatusError] = useState<string | null>(null);

  const leaderBotId = threadBots[team.leaderThreadId] ?? null;
  const findBot = (botId: string) =>
    bots.find((bot) => bot.botId === botId) ?? null;
  const liveMemberBotIds = new Set(
    parties.filter(isStoppableParty).map((p) => p.botId),
  );
  const addableBots = bots.filter(
    (bot) =>
      !bot.temporary &&
      bot.botId !== leaderBotId &&
      !liveMemberBotIds.has(bot.botId),
  );
  const nameOf = (address: string) => teamSenderName(address, parties);
  const partyOf = (address: string) =>
    parties.find((p) =>
      address === "leader" ? p.role === "leader" : p.name === address,
    ) ?? null;

  // Newest message in view on open, and when one arrives while the user is at the bottom.
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const lastSequence = messages.at(-1)?.sequence ?? null;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [lastSequence]);

  return (
    <main
      className="ucu:col-start-2 ucu:flex ucu:min-h-0 ucu:min-w-0 ucu:flex-col ucu:bg-background"
      data-testid="group-chat-view"
    >
      <header className="ucu:shrink-0 ucu:space-y-2 ucu:border-b ucu:border-border-subtle ucu:px-4 ucu:py-2.5">
        <div className="app-drag ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2.5">
          <AvatarCluster parties={parties} bots={bots} size={24} />
          <h1 className="ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:text-sm ucu:font-semibold ucu:text-foreground">
            {title}
          </h1>
          {!ended && leaderBotId ? (
            <div className="app-no-drag">
              <AddBotsMenu
                bots={addableBots}
                onAdd={(botIds) =>
                  onAddBots({ threadId: team.leaderThreadId, botIds }).then(
                    () => setStatusError(null),
                    (error: unknown) => setStatusError(ipcErrorMessage(error)),
                  )
                }
              />
            </div>
          ) : null}
        </div>
        <div className="ucu:flex ucu:flex-wrap ucu:gap-1.5">
          {parties.map((party) => (
            <PartyChip
              key={party.name}
              party={party}
              bot={findBot(party.botId)}
              subscribeBotMemory={subscribeBotMemory}
              onOpen={
                party.threadId ? () => onOpenThread(party.threadId!) : null
              }
              onStop={
                !ended && isStoppableParty(party)
                  ? () =>
                      void confirmAndStopParty(party, onStopParty).catch(
                        (error: unknown) =>
                          setStatusError(ipcErrorMessage(error)),
                      )
                  : null
              }
            />
          ))}
        </div>
        {team.loopHeld ? (
          <p
            className="ucu:text-[11px] ucu:text-muted-foreground"
            data-testid="team-loop-held"
          >
            Member-to-member messages are paused until the leader acts.
          </p>
        ) : null}
        {statusError ? (
          <Alert variant="destructive">
            <AlertDescription>{statusError}</AlertDescription>
          </Alert>
        ) : null}
      </header>

      <div
        ref={scrollRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          atBottomRef.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        className="ucu:min-h-0 ucu:flex-1 ucu:overflow-y-auto"
        data-testid="group-message-list"
      >
        {messages.length === 0 ? (
          <p
            className="ucu:py-10 ucu:text-center ucu:text-sm ucu:text-muted-foreground"
            data-testid="group-empty"
          >
            No messages yet. Post below to start the team.
          </p>
        ) : null}
        <ol className="ucu:mx-auto ucu:flex ucu:w-[min(720px,calc(100%-48px))] ucu:list-none ucu:flex-col ucu:py-6">
          {messages.map((message, index) => {
            const prev = messages[index - 1];
            const continued =
              prev !== undefined &&
              prev.from === message.from &&
              prev.to === message.to &&
              message.kind === "message" &&
              message.mentions.length === 0 &&
              Date.parse(message.createdAt) - Date.parse(prev.createdAt) <
                GROUP_SPAN_MS;
            const party = partyOf(message.from);
            return (
              <GroupMessage
                key={message.messageId}
                message={message}
                continued={continued}
                party={party}
                bot={party ? findBot(party.botId) : null}
                nameOf={nameOf}
                showPending={!ended}
              />
            );
          })}
        </ol>
      </div>

      {/* Unfinished work never enters the history: one live line per working party, replaced as it moves on. */}
      {workingParties.length > 0 ? (
        <ul
          className="ucu:mx-auto ucu:flex ucu:w-[min(720px,calc(100%-32px))] ucu:shrink-0 ucu:list-none ucu:flex-col ucu:gap-1 ucu:pb-2"
          data-testid="group-live-activity"
        >
          {workingParties.map((party) => (
            <li
              key={party.name}
              data-testid="group-live-activity-row"
              className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1.5 ucu:text-[11px] ucu:text-muted-foreground"
            >
              <PartyAvatar
                party={party}
                bot={findBot(party.botId)}
                size={16}
                running
              />
              <span className="ucu:min-w-0 ucu:truncate">
                <span className="ucu:font-medium">{party.name}</span>
                {" · "}
                {(party.threadId && liveActivity[party.threadId]) || "Working"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <footer className="ucu:shrink-0 ucu:border-t ucu:border-border-subtle ucu:py-3">
        <div className="ucu:mx-auto ucu:w-[min(720px,calc(100%-32px))]">
          {ended ? (
            <p
              className="ucu:text-[11px] ucu:text-muted-foreground"
              data-testid="group-ended"
            >
              This team has ended.
            </p>
          ) : (
            <TeamComposer
              teamId={team.teamId}
              parties={parties}
              onPost={onPostToTeam}
            />
          )}
        </div>
      </footer>
    </main>
  );
}

function GroupMessage({
  message,
  continued,
  party,
  bot,
  nameOf,
  showPending,
}: {
  message: TeamMessage;
  continued: boolean;
  party: TeamParty | null;
  bot: BotRecord | null;
  nameOf: (address: string) => string;
  showPending: boolean;
}) {
  const fromUser = message.from === "user";
  const kindLabel = KIND_LABEL[message.kind];
  // Who it is for, after the sender's name: the one recipient of a direct
  // message, or everyone a channel post @-mentions.
  const targets = message.to !== "team" ? [message.to] : message.mentions;
  const meta = (
    <>
      {kindLabel ? (
        <span className="ucu:shrink-0 ucu:rounded-sm ucu:bg-muted ucu:px-1.5 ucu:text-[11px] ucu:text-muted-foreground">
          {kindLabel}
        </span>
      ) : null}
      {targets.length > 0 ? (
        <span
          className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1 ucu:text-xs ucu:text-muted-foreground"
          data-testid="group-message-targets"
        >
          <ChevronRight aria-hidden className="ucu:size-3.5 ucu:shrink-0" />
          <span className="ucu:sr-only">to</span>
          <span className="ucu:truncate">{targets.map(nameOf).join(", ")}</span>
        </span>
      ) : null}
      <time
        dateTime={message.createdAt}
        title={message.createdAt}
        className="ucu:shrink-0 ucu:text-[11px] ucu:text-muted-foreground ucu:tabular-nums"
      >
        {formatTime(message.createdAt)}
      </time>
    </>
  );
  const pending =
    showPending && message.pendingFor.length > 0 ? (
      <p
        className="ucu:mt-1 ucu:text-[11px] ucu:text-muted-foreground"
        data-testid="group-message-pending"
      >
        Not delivered yet: {message.pendingFor.map(nameOf).join(", ")}
      </p>
    ) : null;

  if (fromUser) {
    return (
      <li
        data-testid="group-message"
        data-from="user"
        className={cn(
          "ucu:flex ucu:min-w-0 ucu:flex-col ucu:items-end",
          continued ? "ucu:mt-1" : "ucu:mt-4 ucu:first:mt-0",
        )}
      >
        {continued ? null : (
          <div className="ucu:mb-1 ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2">
            <strong className="ucu:text-sm ucu:font-semibold">You</strong>
            {meta}
          </div>
        )}
        <div className="ucu:max-w-[70%] ucu:min-w-0 ucu:rounded-2xl ucu:rounded-tr-sm ucu:bg-muted ucu:px-3.5 ucu:py-2 ucu:text-sm ucu:[overflow-wrap:anywhere]">
          <MessageResponse isAnimating={false} parseIncompleteMarkdown={false}>
            {teamBodyMarkdown(message.body)}
          </MessageResponse>
        </div>
        {pending}
      </li>
    );
  }

  // The sender's avatar and name share one row; the text sits under it, flush
  // with the avatar's left edge.
  return (
    <li
      data-testid="group-message"
      data-from={message.from}
      className={cn("ucu:min-w-0", continued ? "ucu:mt-1" : "ucu:mt-5 ucu:first:mt-0")}
    >
      {continued ? null : (
        <div className="ucu:mb-1.5 ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2">
          {party ? <PartyAvatar party={party} bot={bot} size={28} /> : null}
          <strong className="ucu:truncate ucu:text-sm ucu:font-semibold">
            {nameOf(message.from)}
          </strong>
          {message.from === "leader" ? (
            <Badge
              variant="secondary"
              className="ucu:rounded-sm ucu:px-1 ucu:py-0 ucu:text-[10px] ucu:font-normal"
            >
              leader
            </Badge>
          ) : null}
          {meta}
        </div>
      )}
      <div className="ucu:min-w-0">
        {/* A recruit task is the member's brief, not a channel post: it sits in a card. */}
        <div
          data-kind={message.kind}
          className={cn(
            "ucu:min-w-0 ucu:text-sm ucu:[overflow-wrap:anywhere]",
            message.kind === "assignment" &&
              "ucu:mt-1 ucu:rounded-md ucu:border ucu:border-border-subtle ucu:bg-muted/40 ucu:px-3 ucu:py-2 ucu:text-muted-foreground",
          )}
        >
          <MessageResponse isAnimating={false} parseIncompleteMarkdown={false}>
            {teamBodyMarkdown(message.body)}
          </MessageResponse>
        </div>
        {pending}
      </div>
    </li>
  );
}

function PartyChip({
  party,
  bot,
  subscribeBotMemory,
  onOpen,
  onStop,
}: {
  party: TeamParty;
  bot: BotRecord | null;
  subscribeBotMemory: SubscribeBotMemory | undefined;
  onOpen: (() => void) | null;
  onStop: (() => void) | null;
}) {
  const status = partyStatusText(party);
  return (
    // The profile card hangs off the name button only: focus returning to the stop button after its dialog must not open it.
    <div
      data-testid="group-party-chip"
      className="ucu:inline-flex ucu:min-w-0 ucu:items-center ucu:gap-1 ucu:rounded-full ucu:border ucu:border-border-subtle ucu:bg-background ucu:py-0.5 ucu:pr-1.5 ucu:pl-0.5 ucu:text-xs"
    >
      <HoverCard openDelay={400}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            disabled={!onOpen}
            onClick={onOpen ?? undefined}
            title={onOpen ? `Open ${party.name}'s chat` : undefined}
            className="ucu:inline-flex ucu:min-w-0 ucu:cursor-pointer ucu:items-center ucu:gap-1.5 ucu:rounded-full ucu:outline-none ucu:disabled:cursor-default"
          >
            <PartyAvatar party={party} bot={bot} size={18} />
            <span className="ucu:max-w-40 ucu:truncate ucu:font-medium">{party.name}</span>
            <PartyBadges party={party} />
            {status ? (
              <span
                className={cn(
                  "ucu:truncate ucu:text-[11px]",
                  party.status === "failed"
                    ? "ucu:text-destructive"
                    : status === "Running"
                      ? "ucu:text-success"
                      : "ucu:text-muted-foreground",
                )}
              >
                {status}
              </span>
            ) : null}
          </button>
        </HoverCardTrigger>
        <HoverCardContent align="start" className="ucu:w-72 ucu:text-xs">
          <PartyProfile
            party={party}
            bot={bot}
            subscribeBotMemory={subscribeBotMemory}
          />
        </HoverCardContent>
      </HoverCard>
      {onStop ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Stop ${party.name}`}
          title={`Stop ${party.name}`}
          onClick={onStop}
          className="ucu:size-4 ucu:text-muted-foreground ucu:hover:text-foreground"
        >
          <Square className="ucu:size-2.5" />
        </Button>
      ) : null}
    </div>
  );
}

/** The bot's own memory entries, kept current as the bot or the user writes to it. */
function useBotMemoryEntries(
  botId: string | null,
  subscribe: SubscribeBotMemory | undefined,
): MemoryEntry[] {
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  useEffect(() => {
    if (!botId || !subscribe) return;
    let cancelled = false;
    const off = subscribe(botId, (next) => {
      if (!cancelled) setEntries(next);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [botId, subscribe]);
  return botId && subscribe ? entries : [];
}

const PROFILE_MEMORY_ENTRIES = 2;

/** Who this bot is: its charter, labels, and the newest things it remembers. */
function PartyProfile({
  party,
  bot,
  subscribeBotMemory,
}: {
  party: TeamParty;
  bot: BotRecord | null;
  subscribeBotMemory: SubscribeBotMemory | undefined;
}) {
  const memory = useBotMemoryEntries(bot?.botId ?? null, subscribeBotMemory);
  return (
    <div data-testid="team-party-profile">
      <div className="ucu:flex ucu:items-center ucu:gap-1.5">
        <strong className="ucu:truncate">{party.name}</strong>
        <PartyBadges party={party} />
      </div>
      {bot?.charter.trim() ? (
        <p
          className="ucu:mt-1 ucu:line-clamp-3 ucu:text-[11px] ucu:text-foreground"
          data-testid="team-party-charter"
        >
          {bot.charter.trim()}
        </p>
      ) : null}
      {bot && bot.capabilities.length > 0 ? (
        <div className="ucu:mt-1 ucu:flex ucu:flex-wrap ucu:gap-1">
          {bot.capabilities.map((cap) => (
            <Badge
              key={cap}
              variant="secondary"
              className="ucu:rounded-sm ucu:px-1.5 ucu:py-0 ucu:text-[10px] ucu:font-normal"
            >
              {cap}
            </Badge>
          ))}
        </div>
      ) : null}
      {memory.length > 0 ? (
        <div
          className="ucu:mt-1 ucu:text-[11px] ucu:text-muted-foreground"
          data-testid="team-party-memory"
        >
          <span className="ucu:font-medium">
            Remembers {memory.length} {memory.length === 1 ? "thing" : "things"}
          </span>
          <ul className="ucu:mt-0.5 ucu:space-y-0.5">
            {memory.slice(-PROFILE_MEMORY_ENTRIES).map((entry) => (
              <li
                key={entry.id}
                title={entry.text}
                className="ucu:line-clamp-1 ucu:border-l ucu:pl-1.5"
              >
                {entry.text}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {party.lastError ? (
        <p className="ucu:mt-0.5 ucu:line-clamp-3 ucu:text-[11px] ucu:text-destructive">
          {party.lastError}
        </p>
      ) : null}
    </div>
  );
}

/** Multi-select of the user's bots; confirm adds them to the chat's team as not-started members. */
function AddBotsMenu({
  bots,
  onAdd,
}: {
  bots: readonly BotRecord[];
  onAdd: (botIds: string[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPicked([]);
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="team-add-bots"
        >
          <UserPlus aria-hidden="true" />
          Add bots
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="ucu:w-60">
        <DropdownMenuLabel>Add bots to this chat</DropdownMenuLabel>
        {bots.length === 0 ? (
          <DropdownMenuItem disabled>No other bots</DropdownMenuItem>
        ) : (
          bots.map((bot) => (
            <DropdownMenuCheckboxItem
              key={bot.botId}
              checked={picked.includes(bot.botId)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) =>
                setPicked((current) =>
                  checked
                    ? [...current, bot.botId]
                    : current.filter((id) => id !== bot.botId),
                )
              }
            >
              <BotAvatar bot={bot} size={16} />
              <span className="ucu:min-w-0 ucu:truncate ucu:font-medium">
                {bot.emoji ? `${bot.emoji} ` : ""}
                {bot.name}
              </span>
              <span className="ucu:ml-auto ucu:shrink-0 ucu:text-[11px] ucu:text-muted-foreground">
                {bot.harness}
              </span>
            </DropdownMenuCheckboxItem>
          ))
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={picked.length === 0 || adding}
          onSelect={() => {
            setAdding(true);
            void onAdd(picked).finally(() => setAdding(false));
          }}
        >
          {picked.length > 1 ? `Add ${picked.length} bots` : "Add bot"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
