import { useMemo } from "react";
import {
  describeTurnWorkingStatus,
  GroupChatView as GroupChatViewBase,
  type AgentThread,
  type GroupChatViewProps,
  type SubscribeBotMemory,
} from "@noop-build/unified-chat-ui";
import { useBots } from "../hooks/useBots";

export {
  AvatarCluster,
  confirmAndStopParty,
  isStoppableParty,
} from "@noop-build/unified-chat-ui";

/** The bot's own memory entries from main, reloaded whenever the bot or the user writes to it. */
const subscribeBotMemory: SubscribeBotMemory = (botId, onEntries) => {
  const load = () =>
    void window.noopDesktop.memory.read({ layer: "bot", botId }).then(
      (file) => onEntries(file.entries),
      () => undefined,
    );
  load();
  return window.noopDesktop.memory.onEvent((event) => {
    if (event.layer === "bot" && event.botId === botId) load();
  });
};

/** threadId → what each thread's running turn is doing now, the same text as the chat's working line. */
function liveActivityByThread(
  threads: readonly AgentThread[],
): Record<string, string> {
  const now = Date.now();
  const activity: Record<string, string> = {};
  for (const thread of threads) {
    const turn = thread.turns?.data.at(-1);
    if (!turn) continue;
    const text = describeTurnWorkingStatus(turn, now).liveActivityText;
    if (text) activity[thread.threadId] = text;
  }
  return activity;
}

/** One team as a group chat, with the bots and memories main holds. */
export function GroupChatView({
  threads,
  ...props
}: Omit<
  GroupChatViewProps,
  "bots" | "threadBots" | "subscribeBotMemory" | "liveActivity"
> & {
  /** The workspace's threads (with turns), kept current by the chat workspace. */
  threads: readonly AgentThread[];
}) {
  const { snapshot } = useBots();
  const liveActivity = useMemo(() => liveActivityByThread(threads), [threads]);
  return (
    <GroupChatViewBase
      {...props}
      liveActivity={liveActivity}
      bots={snapshot?.bots ?? EMPTY_BOTS}
      threadBots={snapshot?.threadBots ?? EMPTY_THREAD_BOTS}
      subscribeBotMemory={subscribeBotMemory}
    />
  );
}

const EMPTY_BOTS: GroupChatViewProps["bots"] = [];
const EMPTY_THREAD_BOTS: GroupChatViewProps["threadBots"] = {};
