// Core types & multi-agent catalog re-exports
export * from './catalog'
export * from './types'
export * from './transport'
export * from './hooks/useUnifiedAgentChat'
export * from './activity-model'
export * from './composer-model'
export * from './harness-model-catalog'
export * from './attention-summary'
export * from './notice-model'
export * from './lib/chat-accent'

// Unified Multi-Agent Chat Surface, Transcript & Item Renderers
export {
  ConversationWorkspace,
  agentEffortOptions,
  type ConversationComposerRenderContext,
  type ConversationWorkspaceProps,
} from './components/ConversationWorkspace'
export {
  ConversationTurn,
  TurnWorkingStatusBar,
  UnifiedTurnTranscript,
  type TranscriptCommand,
  type TranscriptCommandView,
  type UnifiedTurnTranscriptProps,
} from './components/UnifiedTurnTranscript'
export {
  ActivityGroup,
  AgentItemView,
  DiffLineCounts,
  OpenedPullRequestsCard,
  ThinkingBlock,
  TurnDiffRollup,
  classifyActivityCategory,
  formatDuration,
  isActivityItem,
  isFailedItem,
  type ActivityItem,
  type AgentResponseActionPayload,
  type SemanticActivityCategory,
} from './components/AgentItemView'
export { TeamConversation } from './components/TeamConversation'
export { ApprovalCard } from './components/ApprovalCard'
export { NoticeToaster, type NoticeToasterProps } from './components/NoticeToaster'
export { UserInputCard } from './components/UserInputCard'
export { LocalAgentIcon } from './components/LocalAgentIcon'
export { CompactSelect } from './components/CompactSelect'
export {
  WorkspaceAttentionCard,
  type WorkspaceAttentionCardProps,
} from './components/WorkspaceAttentionCard'

// Opinionated 1:1 Orca-style Chatbox & modular controls (opt-in or customizable)
export {
  UnifiedChatComposer,
  type UnifiedChatComposerHandle,
  type UnifiedChatComposerProps,
  type UnifiedChatComposerSubmitPayload,
} from './components/composer/UnifiedChatComposer'
export {
  PERMISSION_MODE_ICONS,
  UnifiedPermissionModeName,
  UnifiedPermissionModePicker,
  type UnifiedPermissionModePickerProps,
} from './components/composer/UnifiedPermissionModePicker'
export {
  UnifiedComposerGoalChip,
  UnifiedComposerModeChip,
  UnifiedComposerPlanChip,
} from './components/composer/UnifiedComposerModeChip'
export {
  UnifiedModelOptionPicker,
  type ComposerEffortChoice,
  type ComposerHarnessChoice,
  type ComposerModelChoice,
  type UnifiedModelOptionPickerProps,
} from './components/composer/UnifiedModelOptionPicker'
export { UnifiedContextUsageRing } from './components/composer/UnifiedContextUsageRing'
export {
  UnifiedPromptQueue,
  type UnifiedPromptQueueProps,
} from './components/composer/UnifiedPromptQueue'
export {
  UnifiedComposerToolbar,
  type UnifiedComposerControl,
} from './components/composer/UnifiedComposerToolbar'
export {
  getSubmitChordShortcutLabel,
  useSteerChordPreview,
} from './components/composer/useSteerChordPreview'

// AI Elements primitives (Streamdown markdown, Shiki code, Reasoning, Shimmer, Tool)
export * from './components/ai-elements/code-block'
export * from './components/ai-elements/message'
export * from './components/ai-elements/reasoning'
export * from './components/ai-elements/shimmer'
export * from './components/ai-elements/tool'
export * from './thread-ownership'

// Bots, bot sidebar and team (group) chat
export * from './bot-avatar'
export * from './bot-sidebar-model'
export * from './bots-ui-model'
export * from './team-command'
export * from './team-mention-model'
export * from './team-message'
export * from './frame-throttle'
export { formatReset } from './lib/format-reset'
export { confirmDialog, type ConfirmDialogOptions } from './lib/confirm-dialog'
export { BotAvatar, type BotAvatarProps } from './components/bots/BotAvatar'
export {
  BotChatChip,
  BotPickerRow,
  ThreadMemoryNotes,
  type BotChatChipProps,
  type BotPickerAgent,
  type BotPickerRowProps,
  type ThreadMemoryNotesProps,
} from './components/bots/ChatBotParts'
export {
  BotEditorDialog,
  type BotAccountChoice,
  type BotAccountChoices,
  type BotEditorAgent,
  type BotEditorDialogProps,
  type BotEditorField,
  type BotEditorTarget,
} from './components/bots/BotEditorDialog'
export { PortalContainerProvider } from './components/ui/portal-container'
export { PartyBadges, TeamComposer, type TeamComposerProps } from './components/TeamComposer'
export { renderTeamCommand } from './components/TeamCommandCard'
export {
  MemberRequestsStrip,
  PendingTeamMessages,
  type MemberRequestsStripProps,
  type PendingTeamMessagesProps,
} from './components/TeamComposerNotices'
export {
  AvatarCluster,
  GroupChatView,
  confirmAndStopParty,
  isStoppableParty,
  type AvatarClusterProps,
  type GroupChatViewProps,
  type SubscribeBotMemory,
} from './components/GroupChatView'
export {
  BotSidebar,
  SidebarNavRow,
  ThreadAccentDot,
  isThreadActiveOrBlocked,
  threadState,
  threadTitle,
  type BotSidebarProps,
} from './components/BotSidebar'
