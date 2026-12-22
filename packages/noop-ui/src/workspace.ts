// noop-ui/workspace: Noop's multi-agent workspace (harness catalog, transport, chat hook,
// composer, bots, bot sidebar and team chat). Agent Protocol renderers and types are in
// noop-ui/agent, primitives in noop-ui/ui.

// Harness catalog, transport and the Agent Protocol chat hook
export * from './catalog'
export * from './workspace-types'
export * from './transport'
export * from './hooks/useUnifiedAgentChat'
export * from './composer-model'
export * from './harness-model-catalog'
export * from './attention-summary'
export * from './lib/chat-accent'
export * from './thread-ownership'
export { desktopChatHost } from './desktop-chat-files'

// Conversation shell
export {
  ConversationWorkspace,
  agentEffortOptions,
  type ConversationComposerRenderContext,
  type ConversationWorkspaceProps,
} from './components/ConversationWorkspace'
export { TeamConversation } from './components/TeamConversation'
export { LocalAgentIcon } from './components/LocalAgentIcon'
export { CompactSelect } from './components/CompactSelect'
export {
  WorkspaceAttentionCard,
  type WorkspaceAttentionCardProps,
} from './components/WorkspaceAttentionCard'

// Composer and its controls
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
