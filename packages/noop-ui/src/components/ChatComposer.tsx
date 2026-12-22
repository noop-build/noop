import {
  Fragment,
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
} from 'react'
import type { ChatStatus, FileUIPart } from 'ai'
import { ArrowUp, FileText, LoaderCircle, Plus, Square, X } from 'lucide-react'
import { Button } from './ui/button'
import { cn } from '../lib/utils'
import { checkComposerFiles, fileMatchesAccept, type ChatComposerRejectReason } from '../composer-files'
import { insertAtCaret } from '../dictation-model'

export { fileMatchesAccept, type ChatComposerRejectReason }

/** A file in the composer: a file part plus an id, preview, and upload state. */
export type ComposerAttachment = {
  id: string
  name: string
  mediaType: string
  url: string
  previewUrl?: string
  pending?: boolean
  byteLength?: number
}

export type ChatComposerSubmit = {
  text: string
  files: FileUIPart[]
  /** The same files with their composer ids and previews. */
  attachments: ComposerAttachment[]
}

export type ChatComposerHandle = {
  focus: () => void
  setDraft: (next: string) => void
  submit: () => void
  openFilePicker: () => void
  /** Adds files as if picked, pasted or dropped (same `accept`, size and count checks), e.g. from a host drop zone. */
  addFiles: (files: File[]) => void
  /** Inserts text at the caret (replacing a selection), spaced from neighbouring words, without sending. */
  insertText: (text: string) => void
}

export type ChatComposerAttachmentContext = {
  index: number
  /** Removes this attachment. */
  remove: () => void
  /** "Remove <filename>", the built-in remove button's accessible name. */
  removeLabel: string
}

export type ChatComposerSendButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'type' | 'disabled' | 'onClick' | 'onMouseDown' | 'children'
> &
  Record<`data-${string}`, string | undefined>

export type ChatComposerToolbarContext = {
  /** The built-in Send / Stop button. */
  primary: ReactNode
  /** The built-in `+` attach button (null when attaching is off). */
  attachButton: ReactNode
  openFilePicker: () => void
}

export type ChatComposerProps = {
  onSubmit: (message: ChatComposerSubmit) => void | Promise<unknown>
  /** `useChat().status`; `submitted` / `streaming` turns Send into Stop when `onStop` is set. */
  status?: ChatStatus
  onStop?: () => void
  /** File input `accept` list; also checked for pasted and dropped files. Empty string turns attaching off. */
  accept?: string
  maxFileBytes?: number
  maxFiles?: number
  onFilesRejected?: (files: File[], reason: ChatComposerRejectReason) => void
  /** Turns a picked file into a file part. Default: a data URL. */
  prepareFile?: (file: File) => Promise<FileUIPart> | FileUIPart
  placeholder?: string
  disabled?: boolean
  autoFocus?: boolean
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  /** Controls beside Send, or a function that renders the whole bottom row. */
  toolbar?: ReactNode | ((context: ChatComposerToolbarContext) => ReactNode)
  /** Content below the composer card. */
  footer?: ReactNode
  className?: string
  /** Renders one attachment in the built-in strip (intake, paste and drop stay built in). */
  renderAttachment?: (attachment: ComposerAttachment, context: ChatComposerAttachmentContext) => ReactNode
  /** Classes for the built-in attachment strip. */
  attachmentsClassName?: string
  /** className, aria-label and data-* for the built-in Send button. */
  sendButtonProps?: ChatComposerSendButtonProps

  // Advanced: used by richer composers built on this one.
  attachments?: readonly ComposerAttachment[]
  onAttachmentsChange?: (attachments: ComposerAttachment[]) => void
  /** Takes over file intake (picker, paste, drop) after validation. */
  onFilesSelected?: (files: File[]) => void | Promise<void>
  /** Replaces the attachment strip; pasted files are then left to the host. */
  attachmentsView?: ReactNode
  /** Renders the hidden file input (default true). */
  filePicker?: boolean
  /** Disables Send even with a draft (default: no draft and no ready file). */
  submitDisabled?: boolean
  /** Runs before the built-in keys; call preventDefault to skip them. Not called during IME composition. */
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  header?: ReactNode
  banner?: ReactNode
  emptyOverlay?: ReactNode
  minHeight?: number
  maxHeight?: number
  cardClassName?: string
  textareaClassName?: string
  textareaProps?: TextareaHTMLAttributes<HTMLTextAreaElement> & Record<`data-${string}`, string | undefined>
  formProps?: FormHTMLAttributes<HTMLFormElement> & Record<`data-${string}`, string | undefined>
  rootRef?: RefObject<HTMLDivElement | null>
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}`))
    reader.readAsDataURL(file)
  })
}

async function defaultPrepareFile(file: File): Promise<FileUIPart> {
  return {
    type: 'file',
    mediaType: file.type || 'application/octet-stream',
    filename: file.name,
    url: await readFileAsDataUrl(file),
  }
}

export function toFileUIPart(attachment: ComposerAttachment): FileUIPart {
  return {
    type: 'file',
    mediaType: attachment.mediaType,
    filename: attachment.name,
    url: attachment.url,
  }
}

export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(
  function ChatComposer(
    {
      onSubmit,
      status = 'ready',
      onStop,
      accept = 'image/*,.pdf,.md,.txt,.json,.csv,.ts,.tsx,.js,.py',
      maxFileBytes,
      maxFiles,
      onFilesRejected,
      prepareFile = defaultPrepareFile,
      placeholder = 'Message…',
      disabled = false,
      autoFocus,
      value,
      defaultValue = '',
      onValueChange,
      toolbar,
      footer,
      className,
      renderAttachment,
      attachmentsClassName,
      sendButtonProps,
      attachments: controlledAttachments,
      onAttachmentsChange,
      onFilesSelected,
      attachmentsView,
      filePicker = true,
      submitDisabled,
      onKeyDown,
      header,
      banner,
      emptyOverlay,
      minHeight = 48,
      maxHeight = 192,
      cardClassName,
      textareaClassName,
      textareaProps,
      formProps,
      rootRef,
    },
    ref
  ) {
    const textareaRef = useRef<HTMLTextAreaElement | null>(null)
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    const isComposingRef = useRef(false)
    const attachEnabled = accept !== ''

    const [internalDraft, setInternalDraft] = useState(defaultValue)
    const draft = value !== undefined ? value : internalDraft
    const draftRef = useRef(draft)
    draftRef.current = draft
    const setDraft = useCallback(
      (next: string) => {
        draftRef.current = next
        if (value === undefined) setInternalDraft(next)
        onValueChange?.(next)
      },
      [onValueChange, value]
    )

    const [internalAttachments, setInternalAttachments] = useState<ComposerAttachment[]>([])
    const attachments = controlledAttachments ?? internalAttachments
    const attachmentsRef = useRef(attachments)
    attachmentsRef.current = attachments
    const setAttachments = useCallback(
      (next: ComposerAttachment[]) => {
        attachmentsRef.current = next
        if (controlledAttachments === undefined) setInternalAttachments(next)
        onAttachmentsChange?.(next)
      },
      [controlledAttachments, onAttachmentsChange]
    )

    // `field-sizing: content` auto-grows natively; measure only as a fallback.
    const resizeTextarea = useCallback(() => {
      const node = textareaRef.current
      if (!node) return
      if (typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')) {
        node.style.removeProperty('height')
        node.style.overflowY = 'auto'
        return
      }
      node.style.height = `${minHeight}px`
      const nextHeight = Math.min(Math.max(node.scrollHeight, minHeight), maxHeight)
      node.style.height = `${nextHeight}px`
      node.style.overflowY = node.scrollHeight > maxHeight ? 'auto' : 'hidden'
    }, [maxHeight, minHeight])

    useLayoutEffect(() => {
      resizeTextarea()
    }, [draft, resizeTextarea])

    const focusedOnceRef = useRef(false)
    // Caret position to restore after insertText re-renders the draft.
    const pendingCaretRef = useRef<number | null>(null)
    useLayoutEffect(() => {
      const caret = pendingCaretRef.current
      const node = textareaRef.current
      if (caret === null || !node) return
      pendingCaretRef.current = null
      node.focus()
      node.setSelectionRange(caret, caret)
    }, [draft])

    const insertText = useCallback(
      (text: string) => {
        const node = textareaRef.current
        const current = draftRef.current
        // A field the user has not been in yet reports its caret at 0; add to the end instead.
        const caretKnown = node && focusedOnceRef.current
        const start = caretKnown ? node.selectionStart : current.length
        const end = caretKnown ? node.selectionEnd : current.length
        const next = insertAtCaret(current, start, end, text)
        if (next.value === current) return
        pendingCaretRef.current = next.caret
        setDraft(next.value)
      },
      [setDraft]
    )

    const [isDraggingOver, setIsDraggingOver] = useState(false)
    const handleFilesIntake = useCallback(
      async (files: File[]) => {
        if (files.length === 0 || !attachEnabled || disabled) return
        const { accepted: ok, rejected } = checkComposerFiles(files, {
          accept,
          maxFileBytes,
          maxFiles,
          attachedCount: attachmentsRef.current.length,
        })
        for (const { reason, files: rejectedFiles } of rejected) onFilesRejected?.(rejectedFiles, reason)
        if (ok.length === 0) return
        if (onFilesSelected) {
          await onFilesSelected(ok)
          return
        }
        const loaded = await Promise.all(
          ok.map(async (file): Promise<ComposerAttachment> => {
            const part = await prepareFile(file)
            return {
              id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
              name: part.filename ?? file.name,
              mediaType: part.mediaType,
              url: part.url,
              previewUrl: part.mediaType.startsWith('image/') ? part.url : undefined,
              byteLength: file.size,
            }
          })
        )
        setAttachments([...attachmentsRef.current, ...loaded])
      },
      [accept, attachEnabled, disabled, maxFileBytes, maxFiles, onFilesRejected, onFilesSelected, prepareFile, setAttachments]
    )

    const openFilePicker = useCallback(() => {
      fileInputRef.current?.click()
    }, [])

    const handleFileInputChange = useCallback(
      (event: ChangeEvent<HTMLInputElement>) => {
        const picked = Array.from(event.target.files ?? [])
        event.target.value = ''
        void handleFilesIntake(picked)
      },
      [handleFilesIntake]
    )

    const handlePaste = useCallback(
      (event: ClipboardEvent<HTMLTextAreaElement>) => {
        if (attachmentsView) return // the host's own upload handler owns paste
        const items = event.clipboardData?.items
        if (!items) return
        const pastedFiles: File[] = []
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i]
          if (item && item.kind === 'file') {
            const file = item.getAsFile()
            if (file) pastedFiles.push(file)
          }
        }
        if (pastedFiles.length > 0) {
          event.preventDefault()
          void handleFilesIntake(pastedFiles)
        }
      },
      [attachmentsView, handleFilesIntake]
    )

    const handleDrop = useCallback(
      (event: DragEvent<HTMLFormElement>) => {
        setIsDraggingOver(false)
        const dropped = Array.from(event.dataTransfer?.files ?? [])
        if (dropped.length > 0) {
          event.preventDefault()
          void handleFilesIntake(dropped)
        }
      },
      [handleFilesIntake]
    )

    const busy = status === 'submitted' || status === 'streaming'
    const stops = busy && Boolean(onStop)
    const readyAttachments = attachments.filter((a) => !a.pending)
    const hasPending = attachments.some((a) => a.pending)
    const sendDisabled =
      submitDisabled ??
      (disabled || hasPending || (draft.trim().length === 0 && readyAttachments.length === 0))

    const submit = useCallback(() => {
      if (sendDisabled) return
      const text = draftRef.current
      const ready = attachmentsRef.current.filter((a) => !a.pending)
      if (!text.trim() && ready.length === 0) return
      setDraft('')
      setAttachments([])
      void Promise.resolve(
        onSubmit({ text, files: ready.map(toFileUIPart), attachments: ready })
      ).then((result) => {
        // A failed send (host returned false) restores what the user typed,
        // unless they already started a new draft.
        if (result === false && draftRef.current === '') {
          setDraft(text)
          setAttachments(ready)
        }
      })
    }, [onSubmit, sendDisabled, setAttachments, setDraft])

    useImperativeHandle(
      ref,
      () => ({
        focus: () => textareaRef.current?.focus(),
        setDraft,
        submit,
        openFilePicker,
        addFiles: (files: File[]) => void handleFilesIntake(files),
        insertText,
      }),
      [handleFilesIntake, insertText, openFilePicker, setDraft, submit]
    )

    const handleKeyDown = useCallback(
      (event: KeyboardEvent<HTMLTextAreaElement>) => {
        // Never intercept keys during active IME composition
        if (isComposingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
          return
        }
        onKeyDown?.(event)
        if (event.defaultPrevented) return
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          if (!busy) submit()
        }
      },
      [busy, onKeyDown, submit]
    )

    const attachButton = attachEnabled ? (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-testid="prompt-upload-trigger"
        aria-label="Attach file"
        disabled={disabled}
        onClick={openFilePicker}
        className="ucu:text-muted-foreground ucu:hover:text-foreground"
      >
        <Plus className="ucu:size-4" aria-hidden="true" />
      </Button>
    ) : null

    const primary = stops ? (
      <Button
        type="button"
        variant="secondary"
        size="icon"
        data-testid="prompt-stop"
        aria-label="Stop"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          if (event.detail <= 1) onStop?.()
        }}
        className="ucu:size-8 ucu:rounded-full"
      >
        <Square className="ucu:size-3.5 ucu:fill-current" aria-hidden="true" />
      </Button>
    ) : (
      <Button
        data-testid="prompt-submit"
        aria-label="Send"
        {...sendButtonProps}
        type="button"
        variant="default"
        size="icon"
        disabled={sendDisabled || busy}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          if (event.detail <= 1) submit()
        }}
        className={cn(
          'ucu:size-8 ucu:rounded-full ucu:bg-primary ucu:text-primary-foreground ucu:hover:bg-primary/90',
          sendButtonProps?.className
        )}
      >
        <ArrowUp className="ucu:size-4" aria-hidden="true" />
      </Button>
    )

    const bottomRow =
      typeof toolbar === 'function' ? (
        toolbar({ primary, attachButton, openFilePicker })
      ) : (
        <div className="ucu:flex ucu:items-center ucu:justify-between ucu:gap-1 ucu:px-0.5 ucu:pt-0.5">
          <div className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1">
            {attachButton}
            {toolbar}
          </div>
          {primary}
        </div>
      )

    const removeAttachment = (id: string) =>
      setAttachments(attachmentsRef.current.filter((item) => item.id !== id))

    return (
      <div ref={rootRef} data-composer-field="" className={cn('ucu-root ucu:relative ucu:min-w-0 ucu:w-full', className)}>
        {filePicker && attachEnabled ? (
          <input
            ref={fileInputRef}
            type="file"
            multiple={maxFiles !== 1}
            accept={accept}
            onChange={handleFileInputChange}
            tabIndex={-1}
            className="ucu:pointer-events-none ucu:fixed ucu:-top-4 ucu:-left-4 ucu:size-0.5 ucu:opacity-0"
          />
        ) : null}

        {header}

        <form
          {...formProps}
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
          onDragOver={(event) => {
            if (attachEnabled && event.dataTransfer?.types.includes('Files')) {
              event.preventDefault()
              setIsDraggingOver(true)
            }
          }}
          onDragLeave={() => setIsDraggingOver(false)}
          onDrop={handleDrop}
          className={cn(
            'ucu:group/composer ucu:w-full ucu:rounded-xl ucu:border ucu:border-composer-border ucu:bg-composer ucu:p-1.5 ucu:shadow-xs ucu:transition-colors ucu:focus-within:border-composer-focus',
            isDraggingOver && 'ucu:border-primary ucu:ring-2 ucu:ring-primary/20',
            disabled && 'ucu:opacity-65',
            cardClassName
          )}
        >
          {attachmentsView}

          {!attachmentsView && attachments.length > 0 ? (
            <div className={cn('ucu:mb-1.5 ucu:flex ucu:flex-wrap ucu:gap-2 ucu:px-1.5 ucu:pt-1.5', attachmentsClassName)}>
              {attachments.map((attachment, index) => {
                const context: ChatComposerAttachmentContext = {
                  index,
                  remove: () => removeAttachment(attachment.id),
                  removeLabel: `Remove ${attachment.name}`,
                }
                return (
                  <Fragment key={attachment.id}>
                    {renderAttachment ? renderAttachment(attachment, context) : <AttachmentTile attachment={attachment} {...context} />}
                  </Fragment>
                )
              })}
            </div>
          ) : null}

          <div className="ucu:relative">
            <textarea
              ref={textareaRef}
              name="message"
              rows={1}
              value={draft}
              disabled={disabled}
              autoFocus={autoFocus}
              placeholder={emptyOverlay ? '' : placeholder}
              aria-label={placeholder}
              {...textareaProps}
              onFocus={(event) => {
                focusedOnceRef.current = true
                textareaProps?.onFocus?.(event)
              }}
              onCompositionStart={() => {
                isComposingRef.current = true
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false
              }}
              onChange={(event) => {
                textareaProps?.onChange?.(event)
                setDraft(event.target.value)
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              style={{ fieldSizing: 'content', minHeight, maxHeight }}
              className={cn(
                'ucu:w-full ucu:resize-none ucu:bg-transparent ucu:px-2 ucu:py-1.5 ucu:text-sm ucu:leading-relaxed ucu:text-foreground ucu:outline-none ucu:placeholder:text-muted-foreground ucu:disabled:cursor-not-allowed',
                textareaClassName
              )}
            />
            {!draft && emptyOverlay}
          </div>

          {banner}

          {bottomRow}
        </form>

        {footer}
      </div>
    )
  }
)

const removeButtonClass =
  'ucu:absolute ucu:-top-1.5 ucu:-right-1.5 ucu:flex ucu:size-4 ucu:cursor-pointer ucu:items-center ucu:justify-center ucu:rounded-full ucu:border ucu:border-border ucu:bg-background ucu:text-muted-foreground ucu:shadow-xs ucu:hover:bg-accent ucu:hover:text-foreground'

function AttachmentTile({ attachment, remove, removeLabel }: { attachment: ComposerAttachment } & ChatComposerAttachmentContext) {
  const removeButton = (
    <button type="button" aria-label={removeLabel} onClick={remove} className={removeButtonClass}>
      <X className="ucu:size-3" aria-hidden="true" />
    </button>
  )
  if (attachment.mediaType.startsWith('image/')) {
    return (
      <div className="ucu:relative ucu:size-14 ucu:shrink-0">
        <div className="ucu:flex ucu:size-full ucu:items-center ucu:justify-center ucu:overflow-hidden ucu:rounded-md ucu:border ucu:border-border ucu:bg-background">
          <img
            src={attachment.previewUrl ?? attachment.url}
            alt={attachment.name}
            className={cn('ucu:size-full ucu:object-cover', attachment.pending && 'ucu:opacity-50')}
          />
          {attachment.pending ? (
            <span className="ucu:absolute ucu:inset-0 ucu:flex ucu:items-center ucu:justify-center ucu:bg-background/40">
              <LoaderCircle className="ucu:size-4 ucu:animate-spin ucu:text-muted-foreground" />
            </span>
          ) : null}
        </div>
        {removeButton}
      </div>
    )
  }
  return (
    <div className="ucu:relative ucu:flex ucu:h-12 ucu:max-w-52 ucu:shrink-0 ucu:items-center ucu:gap-2 ucu:rounded-md ucu:border ucu:border-border ucu:bg-background ucu:px-2.5 ucu:pr-6 ucu:text-xs">
      {attachment.pending ? (
        <LoaderCircle className="ucu:size-4 ucu:shrink-0 ucu:animate-spin ucu:text-muted-foreground" />
      ) : (
        <FileText className="ucu:size-4 ucu:shrink-0 ucu:text-muted-foreground" />
      )}
      <span className="ucu:truncate ucu:text-foreground">{attachment.name}</span>
      {removeButton}
    </div>
  )
}
