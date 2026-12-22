// Root (host hooks) and composer
export {
  ChatRoot,
  useChatHost,
  type ChatHost,
  type ChatRootProps,
} from './components/ChatRoot'
export {
  ChatComposer,
  fileMatchesAccept,
  toFileUIPart,
  type ChatComposerAttachmentContext,
  type ChatComposerHandle,
  type ChatComposerProps,
  type ChatComposerRejectReason,
  type ChatComposerSendButtonProps,
  type ChatComposerSubmit,
  type ChatComposerToolbarContext,
  type ComposerAttachment,
} from './components/ChatComposer'
export {
  DictationButton,
  useDictation,
  type DictationButtonProps,
  type DictationStatus,
  type UseDictationOptions,
  type UseDictationResult,
} from './components/Dictation'

// AI SDK UIMessage renderer
export * from './chat-message-model'
export {
  ChatMessages,
  ToolStatusLine,
  type ChatDataPartRendererProps,
  type ChatDataPartRenderers,
  type ChatMessagesProps,
  type ChatStepView,
  type ChatToolApprovalHandler,
  type ChatToolRenderer,
  type ChatToolRendererProps,
  type ChatToolRenderers,
  type ChatToolStepProps,
  type ToolStatusLineProps,
} from './components/ChatMessages'

// Docked panel, empty-state prompts and tool lifecycle helpers
export {
  ChatPanel,
  ChatPanelBody,
  ChatPanelHeader,
  type ChatPanelBodyProps,
  type ChatPanelHeaderProps,
  type ChatPanelProps,
} from './components/ChatPanel'
export { ChatStarters, type ChatStartersProps } from './components/ChatStarters'
export {
  ChatApprovalCard,
  approvalTool,
  stepTool,
  type ApprovalToolOptions,
  type ChatApprovalCardConfirmButtonProps,
  type ChatApprovalCardProps,
  type StepToolOptions,
} from './components/chat-tool-flows'

// AI Elements primitives (Streamdown markdown, Shiki code, Reasoning, Shimmer, Tool)
export * from './components/ai-elements/code-block'
export * from './components/ai-elements/message'
export * from './components/ai-elements/reasoning'
export * from './components/ai-elements/shimmer'
export * from './components/ai-elements/tool'
export { PortalContainerProvider } from './components/ui/portal-container'
