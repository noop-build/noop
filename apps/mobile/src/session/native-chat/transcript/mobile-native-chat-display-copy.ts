import type { NativeChatMessage } from '../../../../vendor/orca/shared/native-chat/native-chat-types'
import { agentMessageTranscriptText } from '../../../../vendor/orca/shared/agent-session/agent-message-display-text'
import { nativeChatMessageCopyText } from '../../../../vendor/orca/shared/native-chat/transcript/native-chat-message-copy-text'

export function mobileNativeChatDisplayCopyText(message: NativeChatMessage): string {
  return message.role === 'user' && message.from
    ? agentMessageTranscriptText(message.blocks, message.from, message.shortened)
    : nativeChatMessageCopyText(message)
}
