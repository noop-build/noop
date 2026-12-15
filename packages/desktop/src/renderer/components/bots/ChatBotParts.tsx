import { ThreadMemoryNotes as ThreadMemoryNotesView, type ThreadMemoryNotesProps } from '@noop-build/unified-chat-ui'

export { BotChatChip, BotPickerRow } from '@noop-build/unified-chat-ui'

const undoMemoryEvent = (eventId: string) => window.noopDesktop.memory.undo(eventId)

/** Inline "Saved a memory" notes for one thread; Undo goes to main. */
export function ThreadMemoryNotes(props: Omit<ThreadMemoryNotesProps, 'onUndo'>) {
  return <ThreadMemoryNotesView {...props} onUndo={undoMemoryEvent} />
}
