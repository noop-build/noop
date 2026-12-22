import { useRef, useState, type RefObject } from 'react'
import { Reorder, useDragControls, useMotionValue } from 'motion/react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CornerDownRight,
  GripVertical,
  ListEnd,
  ListX,
  LoaderCircle,
  MessageCirclePlus,
  MoreHorizontal,
  Pencil,
  Send,
  Trash2,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import type { ComposerQueuedMessage } from '../../composer-model'
import { cn } from '../../lib/utils'

export type UnifiedPromptQueueProps = {
  items: readonly ComposerQueuedMessage[]
  busy: boolean
  disabled?: boolean
  steerDisabled?: boolean
  pendingId?: string | null
  sideNotePendingId?: string | null
  highlightHeadForSteerChord?: boolean
  onSendNow: (id: string) => void
  onRemove: (id: string) => void
  onEdit?: (item: ComposerQueuedMessage) => void
  onSideNote?: (item: ComposerQueuedMessage) => void
  onReorder?: (orderedIds: string[]) => void
}

export function UnifiedPromptQueue({
  items,
  busy,
  disabled = false,
  steerDisabled = false,
  pendingId = null,
  sideNotePendingId = null,
  highlightHeadForSteerChord = false,
  onSendNow,
  onRemove,
  onEdit,
  onSideNote,
  onReorder,
}: UnifiedPromptQueueProps) {
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set()
  )

  const listRef = useRef<HTMLOListElement>(null)

  if (items.length === 0) return null

  const locked = pendingId !== null || sideNotePendingId !== null
  const ids = items.map((item) => item.id)
  const moveTo = (id: string, to: number) => {
    if (!onReorder) return
    const next = ids.filter((other) => other !== id)
    next.splice(to, 0, id)
    onReorder(next)
  }
  const toggleExpanded = (id: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <Reorder.Group
      as="ol"
      ref={listRef}
      axis="y"
      values={ids}
      onReorder={(next: string[]) => onReorder?.(next)}
      layoutScroll
      aria-label="Queued messages"
      className="ucu:relative ucu:mx-2 ucu:max-h-60 ucu:divide-y ucu:divide-border-subtle ucu:overflow-y-auto ucu:rounded-t-xl ucu:border ucu:border-b-0 ucu:border-composer-border ucu:bg-muted/70 ucu:px-2.5 ucu:py-1"
    >
      {items.map((item, index) => (
        <QueuedRow
          key={item.id}
          item={item}
          index={index}
          count={items.length}
          listRef={listRef}
          busy={busy}
          disabled={disabled}
          steerDisabled={steerDisabled}
          locked={locked}
          pendingId={pendingId}
          sideNotePendingId={sideNotePendingId}
          highlightHead={index === 0 && highlightHeadForSteerChord}
          expanded={expandedIds.has(item.id)}
          onToggleExpanded={() => toggleExpanded(item.id)}
          onSendNow={onSendNow}
          onRemove={onRemove}
          onEdit={onEdit}
          onSideNote={onSideNote}
          onMove={onReorder ? (to) => moveTo(item.id, to) : undefined}
        />
      ))}
    </Reorder.Group>
  )
}

type QueuedRowProps = {
  item: ComposerQueuedMessage
  index: number
  count: number
  listRef: RefObject<HTMLOListElement | null>
  busy: boolean
  disabled: boolean
  steerDisabled: boolean
  locked: boolean
  pendingId: string | null
  sideNotePendingId: string | null
  highlightHead: boolean
  expanded: boolean
  onToggleExpanded: () => void
  onSendNow: (id: string) => void
  onRemove: (id: string) => void
  onEdit?: (item: ComposerQueuedMessage) => void
  onSideNote?: (item: ComposerQueuedMessage) => void
  onMove?: (to: number) => void
}

function QueuedRow({
  item,
  index,
  count,
  listRef,
  busy,
  disabled,
  steerDisabled,
  locked,
  pendingId,
  sideNotePendingId,
  highlightHead,
  expanded,
  onToggleExpanded,
  onSendNow,
  onRemove,
  onEdit,
  onSideNote,
  onMove,
}: QueuedRowProps) {
  const dragControls = useDragControls()
  const [dragging, setDragging] = useState(false)
  const rowRef = useRef<HTMLLIElement>(null)
  const y = useMotionValue(0)
  const id = item.id
  const pending =
    Boolean(item.pending) ||
    pendingId === id ||
    sideNotePendingId === id
  const images =
    item.attachments?.filter((a) => a.mediaType.startsWith('image/')) ?? []
  const isLong = item.text.length > 140 || item.text.includes('\n')

  const draggable = Boolean(onMove) && count > 1 && !pending && !item.error

  return (
    <Reorder.Item
      as="li"
      value={id}
      dragListener={false}
      dragControls={dragControls}
      ref={rowRef}
      style={{ y }}
      onDragStart={() => setDragging(true)}
      onDrag={() => {
        // Keep the dragged row inside the list, which clips its overflow.
        // motion's dragConstraints go stale once a reorder moves the row's
        // layout slot, so clamp against the current slot on every drag frame.
        const row = rowRef.current
        const list = listRef.current
        if (!row || !list) return
        const min = list.scrollTop - row.offsetTop
        const max = min + list.clientHeight - row.offsetHeight
        y.set(Math.min(Math.max(y.get(), min), max))
      }}
      onDragEnd={() => setDragging(false)}
      data-queued-message-id={id}
      className={cn(
        'ucu:py-1.5 ucu:text-xs ucu:transition-colors',
        highlightHead && 'ucu:rounded-md ucu:bg-accent ucu:px-1.5',
        dragging &&
          'ucu:relative ucu:-mx-1.5 ucu:rounded-md ucu:bg-accent ucu:px-1.5 ucu:shadow-md ucu:ring-1 ucu:ring-border'
      )}
    >
      <div className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2">
        {pending ? (
          <LoaderCircle
            aria-hidden="true"
            className="ucu:size-3.5 ucu:shrink-0 ucu:animate-spin ucu:text-muted-foreground"
          />
        ) : item.error ? (
          <AlertCircle
            aria-hidden="true"
            className="ucu:size-3.5 ucu:shrink-0 ucu:text-destructive"
          />
        ) : draggable ? (
          <button
            type="button"
            aria-label={`Reorder queued message ${index + 1}`}
            title="Drag to reorder"
            disabled={locked}
            onPointerDown={(event) => {
              if (!locked) dragControls.start(event)
            }}
            className="ucu:shrink-0 ucu:cursor-grab ucu:touch-none ucu:text-muted-foreground ucu:active:cursor-grabbing ucu:disabled:cursor-not-allowed ucu:disabled:opacity-40"
          >
            <GripVertical aria-hidden="true" className="ucu:size-3.5" />
          </button>
        ) : (
          <ListEnd
            aria-hidden="true"
            className="ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground"
          />
        )}
        {images.length > 0 ? (
          <div className="ucu:flex ucu:max-w-24 ucu:shrink-0 ucu:gap-1 ucu:overflow-x-auto">
            {images.map((attachment, imageIndex) => (
              <img
                key={`${attachment.url}:${imageIndex}`}
                src={attachment.previewUrl ?? attachment.url}
                alt={
                  attachment.name.split('/').pop() ||
                  `Queued image ${imageIndex + 1}`
                }
                className="ucu:size-7 ucu:shrink-0 ucu:rounded-md ucu:border ucu:border-border ucu:object-cover"
              />
            ))}
          </div>
        ) : null}
        <p
          className="ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:text-sm ucu:text-foreground"
          title={item.text}
        >
          {item.text}
        </p>
        {isLong ? (
          <button
            type="button"
            aria-label={expanded ? 'Show less' : 'Show full message'}
            aria-expanded={expanded}
            onClick={onToggleExpanded}
            className="ucu:shrink-0 ucu:rounded-md ucu:p-1 ucu:text-muted-foreground ucu:hover:bg-accent ucu:hover:text-foreground"
          >
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'ucu:size-3.5 ucu:transition-transform',
                expanded && 'ucu:rotate-180'
              )}
            />
          </button>
        ) : null}
        {busy && steerDisabled ? null : (
          <button
            type="button"
            aria-label={`${busy ? 'Steer' : 'Send'} queued message ${index + 1}`}
            title={
              busy
                ? 'Submit without interrupting the model'
                : 'Send this message now'
            }
            disabled={disabled || locked}
            onClick={() => onSendNow(id)}
            className="ucu:flex ucu:shrink-0 ucu:cursor-pointer ucu:items-center ucu:gap-1 ucu:rounded-md ucu:px-1.5 ucu:py-1 ucu:text-xs ucu:text-muted-foreground ucu:transition-colors ucu:hover:bg-accent ucu:hover:text-foreground ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring ucu:disabled:cursor-not-allowed ucu:disabled:opacity-40"
          >
            {busy ? (
              <CornerDownRight aria-hidden="true" className="ucu:size-3.5" />
            ) : (
              <Send aria-hidden="true" className="ucu:size-3" />
            )}
            <span>
              {sideNotePendingId === id
                ? 'Opening…'
                : pending
                  ? 'Sending…'
                  : busy
                    ? 'Steer'
                    : 'Send now'}
            </span>
          </button>
        )}
        <button
          type="button"
          aria-label={`Delete queued message ${index + 1}`}
          title="Delete"
          disabled={locked}
          onClick={() => onRemove(id)}
          className="ucu:shrink-0 ucu:cursor-pointer ucu:rounded-md ucu:p-1.5 ucu:text-muted-foreground ucu:transition-colors ucu:hover:bg-accent ucu:hover:text-foreground ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring ucu:disabled:cursor-not-allowed ucu:disabled:opacity-40"
        >
          <Trash2 aria-hidden="true" className="ucu:size-3.5" />
        </button>
        {onEdit || onSideNote || onMove ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`More actions for queued message ${index + 1}`}
                disabled={locked}
                className="ucu:shrink-0 ucu:cursor-pointer ucu:rounded-md ucu:p-1.5 ucu:text-muted-foreground ucu:transition-colors ucu:hover:bg-accent ucu:hover:text-foreground ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring ucu:disabled:cursor-not-allowed ucu:disabled:opacity-40"
              >
                <MoreHorizontal aria-hidden="true" className="ucu:size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {onEdit ? (
                <DropdownMenuItem onSelect={() => onEdit(item)}>
                  <Pencil />
                  Edit message
                </DropdownMenuItem>
              ) : null}
              {onSideNote ? (
                <DropdownMenuItem
                  disabled={disabled}
                  onSelect={() => onSideNote(item)}
                >
                  <MessageCirclePlus />
                  Open in side note
                </DropdownMenuItem>
              ) : null}
              {onMove ? (
                <>
                  <DropdownMenuItem
                    disabled={index === 0}
                    onSelect={() => onMove(index - 1)}
                  >
                    <ArrowUp />
                    Move up
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={index === count - 1}
                    onSelect={() => onMove(index + 1)}
                  >
                    <ArrowDown />
                    Move down
                  </DropdownMenuItem>
                </>
              ) : null}
              <DropdownMenuItem onSelect={() => onRemove(id)}>
                <ListX />
                Cancel queuing
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {expanded ? (
        <p className="ucu:mt-1.5 ucu:max-h-48 ucu:overflow-y-auto ucu:pl-5.5 ucu:text-xs ucu:leading-relaxed ucu:whitespace-pre-wrap ucu:break-words ucu:text-foreground">
          {item.text}
        </p>
      ) : null}
      {item.error ? (
        <p
          role="alert"
          className="ucu:mt-1 ucu:pl-5.5 ucu:text-xs ucu:break-words ucu:text-destructive"
        >
          {item.error}
        </p>
      ) : null}
    </Reorder.Item>
  )
}
