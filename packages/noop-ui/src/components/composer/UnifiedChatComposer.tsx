import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  ArrowUp,
  CornerDownRight,
  FileText,
  ListEnd,
  LoaderCircle,
  Mic,
  Plus,
  Save,
  Square,
  X,
} from 'lucide-react'
import { SkillIcon } from '../SkillIcon'
import { Button } from '../ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../ui/tooltip'
import {
  AGENT_CHAT_PERMISSION_MODES,
  DEFAULT_COMPOSER_SLASH_COMMANDS,
  composerSkillQuery,
  composerSkillReferences,
  computeComposerSendState,
  deriveContextUsageSummary,
  matchComposerSlashCommands,
  type AgentChatPermissionMode,
  type ComposerAttachment,
  type ComposerContextUsageSummary,
  type ComposerFollowUpBehavior,
  type ComposerInteractionMode,
  type ComposerQueuedMessage,
  type ComposerSkill,
  type ComposerSlashCommandItem,
} from '../../composer-model'
import {
  UnifiedPermissionModePicker,
} from './UnifiedPermissionModePicker'
import {
  UnifiedComposerGoalChip,
  UnifiedComposerPlanChip,
} from './UnifiedComposerModeChip'
import {
  UnifiedModelOptionPicker,
  type ComposerEffortChoice,
  type ComposerHarnessChoice,
  type ComposerModelChoice,
} from './UnifiedModelOptionPicker'
import { UnifiedContextUsageRing } from './UnifiedContextUsageRing'
import { UnifiedPromptQueue } from './UnifiedPromptQueue'
import {
  UnifiedComposerToolbar,
  type UnifiedComposerControl,
} from './UnifiedComposerToolbar'
import {
  getSubmitChordShortcutLabel,
  useSteerChordPreview,
} from './useSteerChordPreview'
import { cn } from '../../lib/utils'

const skillAccent = 'ucu:text-[var(--noop-thread-accent,var(--chat-accent))]'

export type UnifiedChatComposerSubmitPayload = {
  text: string
  attachments: ComposerAttachment[]
  interactionMode: ComposerInteractionMode
  permissionMode: AgentChatPermissionMode
  modelId: string | null
  reasoningEffort: string | null
  /** True when user invoked Cmd/Ctrl+Enter while working to trigger the alternate follow-up behavior */
  alternate?: boolean
}

export type UnifiedChatComposerHandle = {
  focus: () => void
  setDraft: (next: string) => void
  appendText: (text: string) => void
  submit: () => void
}

export type UnifiedChatComposerProps = {
  /** Visual density: `'embedded'` (default Orca chat pane card), `'standalone'` (hero/launch), or `'launch'` (minimal) */
  variant?: 'embedded' | 'standalone' | 'launch'
  /** Controlled draft value; omit to let composer manage its own draft state */
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  placeholder?: string
  /** Who a plain message goes to (e.g. a bot's name); the chat-mode placeholder reads `Message <name>`. */
  messageTargetName?: string
  /** Optional custom overlay inside the input area (e.g. rotating placeholder) when draft is empty */
  emptyOverlay?: ReactNode

  /** Agent & Model controls */
  agentId?: string
  harnesses?: readonly ComposerHarnessChoice[]
  onAgentChange?: (agentId: string) => void
  models?: readonly ComposerModelChoice[]
  selectedModelId?: string | null
  onModelChange?: (modelId: string) => void
  modelSelectionDisabled?: boolean
  modelDisabledReason?: string | null
  reasoningEffort?: string | null
  reasoningOptions?: readonly ComposerEffortChoice[]
  onReasoningEffortChange?: (effort: string) => void
  showModelControls?: boolean

  /** Permission / Approval policy picker (left toolbar after Attach) */
  permissionMode?: AgentChatPermissionMode
  supportedPermissionModes?: readonly AgentChatPermissionMode[]
  onPermissionModeChange?: (mode: AgentChatPermissionMode) => void
  showPermissionPicker?: boolean
  permissionDisabled?: boolean

  /** Interaction mode (`default` / `plan` / `goal`) */
  interactionMode?: ComposerInteractionMode
  onInteractionModeChange?: (mode: ComposerInteractionMode) => void
  supportsGoalMode?: boolean
  interactionModeDisabled?: boolean

  /** Context window usage ring */
  contextUsage?: ComposerContextUsageSummary | null
  contextWindowFraction?: number | null
  showContextUsage?: boolean

  /** Attachments */
  attachments?: readonly ComposerAttachment[]
  onAttachmentsChange?: (attachments: ComposerAttachment[]) => void
  /** Custom async file handler (e.g. upload to `/api/files/upload`); if omitted, reads local files as data URLs */
  onFilesSelected?: (files: File[]) => void | Promise<void>
  /** Custom click handler for the `+` Attach button; if omitted, opens file input */
  onOpenAttachmentPicker?: () => void
  /** Optional custom left-toolbar node replacing the built-in `+` button */
  customAttachControl?: ReactNode
  /** Optional custom leading content above the textarea (e.g. custom file preview strip) */
  leadingContent?: ReactNode
  attachAccept?: string
  attachDisabled?: boolean
  showAttachButton?: boolean

  /** Voice Dictation */
  showDictation?: boolean
  dictationDisabled?: boolean
  isDictating?: boolean
  isDictationHoldMode?: boolean
  onDictationToggle?: () => void
  onDictationHoldStart?: () => void
  onDictationHoldEnd?: () => void

  /** Execution & polymorphic Send / Stop / Steer state */
  disabled?: boolean
  sendBlockedReason?: string | null
  isWorking?: boolean
  isStopping?: boolean
  canStop?: boolean
  stopLabel?: string
  keepStopVisibleWithDraft?: boolean
  followUpBehavior?: ComposerFollowUpBehavior
  offersFollowUpChoice?: boolean
  onSubmit: (payload: UnifiedChatComposerSubmitPayload) => void | Promise<unknown>
  onStop?: () => void

  /** Queued messages strip & head-steering */
  queuedMessages?: readonly ComposerQueuedMessage[]
  queueDisabled?: boolean
  queueSteerDisabled?: boolean
  queuePendingId?: string | null
  queueSideNotePendingId?: string | null
  onSendQueuedNow?: (id: string) => void
  onRemoveQueued?: (id: string) => void
  onEditQueued?: (item: ComposerQueuedMessage) => void
  onSideNoteQueued?: (item: ComposerQueuedMessage) => void
  onReorderQueued?: (orderedIds: string[]) => void
  onSteerHeadQueued?: () => boolean | void

  /** Inline edit session mode */
  editSession?: {
    canSave: boolean
    onSave: () => void
    onCancel: () => void
  }

  /** Slash commands */
  enableSlashCommands?: boolean
  slashCommands?: readonly ComposerSlashCommandItem[]
  skills?: readonly ComposerSkill[]

  /** Extra slots & DOM/test attributes */
  notices?: ReactNode
  bannerContent?: ReactNode
  workspaceFooter?: ReactNode
  className?: string
  cardClassName?: string
  minHeight?: number
  maxHeight?: number
  dataTestId?: string
  textareaTestId?: string
  submitTestId?: string
  stopTestId?: string
  textareaAriaLabel?: string
  rootDataAttributes?: Record<string, string | undefined>
  submitDataAttributes?: Record<string, string | undefined>
}

interface BrowserSpeechRecognitionInstance {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

function getBrowserSpeechRecognitionCtor():
  | (new () => BrowserSpeechRecognitionInstance)
  | null {
  if (typeof window === 'undefined') return null
  const win = window as unknown as Record<string, unknown>
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition
  return typeof ctor === 'function'
    ? (ctor as new () => BrowserSpeechRecognitionInstance)
    : null
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}`))
    reader.readAsDataURL(file)
  })
}

export const UnifiedChatComposer = forwardRef<
  UnifiedChatComposerHandle,
  UnifiedChatComposerProps
>(function UnifiedChatComposer(
  {
    variant = 'embedded',
    value,
    defaultValue = '',
    onValueChange,
    placeholder,
    messageTargetName,
    emptyOverlay,
    agentId = 'codex',
    harnesses = [],
    onAgentChange,
    models = [],
    selectedModelId = null,
    onModelChange,
    modelSelectionDisabled = false,
    modelDisabledReason = null,
    reasoningEffort = null,
    reasoningOptions = [],
    onReasoningEffortChange,
    showModelControls = true,
    permissionMode: controlledPermissionMode,
    supportedPermissionModes = AGENT_CHAT_PERMISSION_MODES,
    onPermissionModeChange,
    showPermissionPicker = true,
    permissionDisabled = false,
    interactionMode: controlledInteractionMode,
    onInteractionModeChange,
    supportsGoalMode = false,
    interactionModeDisabled = false,
    contextUsage = null,
    contextWindowFraction = null,
    showContextUsage = true,
    attachments: controlledAttachments,
    onAttachmentsChange,
    onFilesSelected,
    onOpenAttachmentPicker,
    customAttachControl,
    leadingContent,
    attachAccept = 'image/*,.pdf,.md,.txt,.json,.csv,.ts,.tsx,.js,.py',
    attachDisabled = false,
    showAttachButton = true,
    showDictation = true,
    dictationDisabled = false,
    isDictating: controlledIsDictating,
    isDictationHoldMode = false,
    onDictationToggle,
    onDictationHoldStart,
    onDictationHoldEnd,
    disabled = false,
    sendBlockedReason = null,
    isWorking = false,
    isStopping = false,
    canStop = true,
    stopLabel,
    keepStopVisibleWithDraft = false,
    followUpBehavior = 'queue',
    offersFollowUpChoice = true,
    onSubmit,
    onStop,
    queuedMessages = [],
    queueDisabled = false,
    queueSteerDisabled = false,
    queuePendingId = null,
    queueSideNotePendingId = null,
    onSendQueuedNow,
    onRemoveQueued,
    onEditQueued,
    onSideNoteQueued,
    onReorderQueued,
    onSteerHeadQueued,
    editSession,
    enableSlashCommands = true,
    slashCommands = DEFAULT_COMPOSER_SLASH_COMMANDS,
    skills,
    notices,
    bannerContent,
    workspaceFooter,
    className,
    cardClassName,
    minHeight = variant === 'standalone' ? 84 : 48,
    maxHeight = 192,
    dataTestId = 'conversation-chatbox',
    textareaTestId = 'prompt-input',
    submitTestId = 'prompt-submit',
    stopTestId = 'prompt-stop',
    textareaAriaLabel,
    rootDataAttributes,
    submitDataAttributes,
  },
  ref
) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const mirrorRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const isComposingRef = useRef(false)
  const sentHistoryRef = useRef<string[]>([])
  const historyIndexRef = useRef<number>(-1)
  const savedLiveDraftRef = useRef<string>('')
  const speechRecognitionRef = useRef<BrowserSpeechRecognitionInstance | null>(
    null
  )
  const pickerId = useId()

  // Draft state (controlled or uncontrolled)
  const [internalDraft, setInternalDraft] = useState(defaultValue)
  const draft = value !== undefined ? value : internalDraft
  const draftRef = useRef(draft)
  draftRef.current = draft

  const setDraft = useCallback(
    (next: string) => {
      draftRef.current = next
      if (value === undefined) {
        setInternalDraft(next)
      }
      onValueChange?.(next)
    },
    [onValueChange, value]
  )

  // Permission mode (controlled or uncontrolled)
  const [internalPermissionMode, setInternalPermissionMode] =
    useState<AgentChatPermissionMode>('ask')
  const permissionMode = controlledPermissionMode ?? internalPermissionMode
  const setPermissionMode = useCallback(
    (next: AgentChatPermissionMode) => {
      if (controlledPermissionMode === undefined) {
        setInternalPermissionMode(next)
      }
      onPermissionModeChange?.(next)
    },
    [controlledPermissionMode, onPermissionModeChange]
  )

  // Interaction mode (controlled or uncontrolled)
  const [internalInteractionMode, setInternalInteractionMode] =
    useState<ComposerInteractionMode>('default')
  const interactionMode = controlledInteractionMode ?? internalInteractionMode
  const setInteractionMode = useCallback(
    (next: ComposerInteractionMode) => {
      if (controlledInteractionMode === undefined) {
        setInternalInteractionMode(next)
      }
      onInteractionModeChange?.(next)
    },
    [controlledInteractionMode, onInteractionModeChange]
  )

  // Attachments (controlled or uncontrolled)
  const [internalAttachments, setInternalAttachments] = useState<
    ComposerAttachment[]
  >([])
  const attachments = controlledAttachments ?? internalAttachments
  const setAttachments = useCallback(
    (next: ComposerAttachment[]) => {
      if (controlledAttachments === undefined) {
        setInternalAttachments(next)
      }
      onAttachmentsChange?.(next)
    },
    [controlledAttachments, onAttachmentsChange]
  )

  // Built-in Web Speech dictation fallback when host provides no custom dictation handler
  const [localDictating, setLocalDictating] = useState(false)
  const [speechSupported, setSpeechSupported] = useState(false)
  useEffect(() => {
    setSpeechSupported(getBrowserSpeechRecognitionCtor() !== null)
    return () => {
      speechRecognitionRef.current?.stop()
      speechRecognitionRef.current = null
    }
  }, [])

  const usesExternalDictation = Boolean(
    onDictationToggle || onDictationHoldStart
  )
  const activeDictating = usesExternalDictation
    ? Boolean(controlledIsDictating)
    : localDictating
  const effectiveDictationDisabled =
    dictationDisabled ||
    disabled ||
    (!usesExternalDictation && !speechSupported)

  const toggleLocalDictation = useCallback(() => {
    if (localDictating) {
      speechRecognitionRef.current?.stop()
      speechRecognitionRef.current = null
      setLocalDictating(false)
      return
    }
    const Ctor = getBrowserSpeechRecognitionCtor()
    if (!Ctor) return
    const recognition = new Ctor()
    recognition.continuous = true
    recognition.interimResults = false
    recognition.lang =
      (typeof navigator !== 'undefined' && navigator.language) || 'en-US'
    recognition.onresult = (event) => {
      let transcript = ''
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i]
        if (res?.isFinal && res[0]?.transcript) {
          transcript += `${res[0].transcript.trim()} `
        }
      }
      const cleaned = transcript.trim()
      if (cleaned) {
        const prev = draftRef.current.trimEnd()
        setDraft(prev.length > 0 ? `${prev} ${cleaned}` : cleaned)
      }
    }
    recognition.onerror = () => setLocalDictating(false)
    recognition.onend = () => {
      speechRecognitionRef.current = null
      setLocalDictating(false)
    }
    speechRecognitionRef.current = recognition
    setLocalDictating(true)
    textareaRef.current?.focus()
    try {
      recognition.start()
    } catch {
      setLocalDictating(false)
    }
  }, [localDictating, setDraft])

  const handleDictationToggle = useCallback(() => {
    if (usesExternalDictation) {
      onDictationToggle?.()
    } else {
      toggleLocalDictation()
    }
  }, [onDictationToggle, toggleLocalDictation, usesExternalDictation])

  // Auto-resize textarea
  const resizeTextarea = useCallback(() => {
    const node = textareaRef.current
    if (!node) return
    // `field-sizing: content` auto-grows natively; measure only as a fallback.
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

  const [dismissedPickerDraft, setDismissedPickerDraft] = useState<
    string | null
  >(null)
  const [activePickerIndex, setActivePickerIndex] = useState(0)
  const [caret, setCaret] = useState<number | null>(null)
  const skillTrigger = useMemo(
    () => skills?.length && caret !== null && !disabled && dismissedPickerDraft !== draft
      ? composerSkillQuery(draft, caret)
      : null,
    [skills, caret, disabled, dismissedPickerDraft, draft]
  )
  const skillReferences = useMemo(() => composerSkillReferences(draft, skills), [draft, skills])
  const matchedSlashCommands = useMemo(() => {
    if (
      !enableSlashCommands ||
      variant === 'launch' ||
      dismissedPickerDraft === draft
    ) {
      return []
    }
    const available = supportsGoalMode
      ? slashCommands
      : slashCommands.filter((cmd) => cmd.id !== 'goal')
    return matchComposerSlashCommands(draft, available)
  }, [
    draft,
    enableSlashCommands,
    slashCommands,
    dismissedPickerDraft,
    supportsGoalMode,
    variant,
  ])
  const pickerItems = useMemo(() =>
    skillTrigger
      ? (skills ?? [])
          .filter((skill) =>
            skill.slug.toLowerCase().includes(skillTrigger.query) ||
            skill.name.toLowerCase().includes(skillTrigger.query)
          )
          .sort((a, b) =>
            Number(b.slug.toLowerCase() === skillTrigger.query) -
            Number(a.slug.toLowerCase() === skillTrigger.query)
          )
          .map((skill) => ({ id: skill.slug, label: skill.name, description: skill.description, skill }))
      : matchedSlashCommands.map((command) => ({ ...command, slashCommand: command })),
    [skillTrigger, skills, matchedSlashCommands]
  )
  const pickerOpen = pickerItems.length > 0
  const selectedPickerIndex = Math.min(activePickerIndex, pickerItems.length - 1)

  useLayoutEffect(() => {
    if (mirrorRef.current && textareaRef.current) {
      mirrorRef.current.scrollTop = textareaRef.current.scrollTop
    }
  }, [draft, skillReferences])

  useEffect(() => {
    if (skillTrigger && pickerOpen) {
      document.getElementById(`${pickerId}-option-${selectedPickerIndex}`)
        ?.scrollIntoView({ block: 'nearest' })
    }
  }, [pickerId, pickerOpen, selectedPickerIndex, skillTrigger])

  const executeSlashCommand = useCallback(
    (item: ComposerSlashCommandItem) => {
      setDraft('')
      setActivePickerIndex(0)
      if (item.sendAsPrompt) {
        if (disabled) return
        void onSubmit({
          text: item.command,
          attachments: [],
          interactionMode,
          permissionMode,
          modelId: selectedModelId,
          reasoningEffort,
        })
        return
      }
      if (item.id === 'plan') {
        setInteractionMode('plan')
      } else if (item.id === 'default') {
        setInteractionMode('default')
      } else if (item.id === 'goal' && supportsGoalMode) {
        setInteractionMode('goal')
      } else if (item.id === 'permissions') {
        const idx = supportedPermissionModes.indexOf(permissionMode)
        const next =
          supportedPermissionModes[(idx + 1) % supportedPermissionModes.length]
        if (next) setPermissionMode(next)
      } else if (item.id === 'model') {
        const trigger = rootRef.current?.querySelector<HTMLButtonElement>(
          '[data-testid="chat-model-settings-trigger"]'
        )
        trigger?.click()
        return
      }
      textareaRef.current?.focus()
    },
    [
      disabled,
      interactionMode,
      onSubmit,
      permissionMode,
      reasoningEffort,
      selectedModelId,
      setDraft,
      setInteractionMode,
      setPermissionMode,
      supportedPermissionModes,
      supportsGoalMode,
    ]
  )

  const pickSuggestion = useCallback((item: (typeof pickerItems)[number]) => {
    if ('slashCommand' in item) {
      executeSlashCommand(item.slashCommand)
      return
    }
    const node = textareaRef.current
    if (!node || !skillTrigger) return
    const end = skillTrigger.end + (draft[skillTrigger.end] === ' ' ? 1 : 0)
    node.setRangeText(`$${item.skill.slug} `, skillTrigger.start, end, 'end')
    node.focus()
    setCaret(node.selectionEnd)
    setActivePickerIndex(0)
    setDraft(node.value)
  }, [draft, executeSlashCommand, setDraft, skillTrigger])

  // File intake (picker / paste / drag-and-drop)
  const [isDraggingOver, setIsDraggingOver] = useState(false)
  const handleFilesIntake = useCallback(
    async (files: File[]) => {
      if (files.length === 0 || attachDisabled || disabled) return
      if (onFilesSelected) {
        await onFilesSelected(files)
        return
      }
      const loaded = await Promise.all(
        files.map(async (file): Promise<ComposerAttachment> => {
          const dataUrl = await readFileAsDataUrl(file)
          return {
            id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            name: file.name,
            mediaType: file.type || 'application/octet-stream',
            url: dataUrl,
            previewUrl: file.type.startsWith('image/') ? dataUrl : undefined,
            byteLength: file.size,
          }
        })
      )
      setAttachments([...attachments, ...loaded])
    },
    [attachDisabled, attachments, disabled, onFilesSelected, setAttachments]
  )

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
      if (leadingContent) return // caller's own upload handler owns document paste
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
    [handleFilesIntake, leadingContent]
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

  // Context usage normalization (always shows the bottom-right context ring when `showContextUsage` is true)
  const resolvedContextUsage = useMemo<ComposerContextUsageSummary | null>(() => {
    if (!showContextUsage) return null
    if (contextUsage) return contextUsage
    return deriveContextUsageSummary({
      contextWindowFraction,
      modelRef: selectedModelId ?? agentId,
      showZeroWhenEmpty: variant !== 'launch',
    })
  }, [
    agentId,
    contextUsage,
    contextWindowFraction,
    selectedModelId,
    showContextUsage,
    variant,
  ])

  // Send / Stop / Steer state machine
  const sendState = useMemo(
    () =>
      computeComposerSendState({
        draft,
        attachments,
        disabled,
        sendBlockedReason,
        isWorking,
        isStopping,
        canStop: canStop && Boolean(onStop),
        keepStopVisibleWithDraft,
        followUpBehavior,
        offersFollowUpChoice,
        editSession: editSession ? { canSave: editSession.canSave } : undefined,
      }),
    [
      attachments,
      canStop,
      disabled,
      draft,
      editSession,
      followUpBehavior,
      isStopping,
      isWorking,
      keepStopVisibleWithDraft,
      offersFollowUpChoice,
      onStop,
      sendBlockedReason,
    ]
  )

  const triggerSend = useCallback(
    (options?: { alternate?: boolean }) => {
      if (editSession) {
        if (!sendState.sendButtonDisabled) editSession.onSave()
        return
      }
      if (sendState.sendButtonDisabled && !options?.alternate) return
      const trimmed = draftRef.current.trim()
      const readyAttachments = attachments.filter((a) => !a.pending)
      if (!trimmed && readyAttachments.length === 0) return

      // Record in prompt recall history
      if (trimmed) {
        const last = sentHistoryRef.current.at(-1)
        if (last !== trimmed) {
          sentHistoryRef.current = [...sentHistoryRef.current.slice(-49), trimmed]
        }
      }
      historyIndexRef.current = -1
      savedLiveDraftRef.current = ''

      const payload: UnifiedChatComposerSubmitPayload = {
        text: draftRef.current,
        attachments: readyAttachments,
        interactionMode,
        permissionMode,
        modelId: selectedModelId,
        reasoningEffort,
        ...(options?.alternate ? { alternate: true } : {}),
      }
      setDraft('')
      setAttachments([])
      void Promise.resolve(onSubmit(payload)).then((result) => {
        // A failed send (host returned false) restores what the user typed,
        // unless they already started a new draft.
        if (result === false && draftRef.current === '') {
          setDraft(payload.text)
          setAttachments(readyAttachments)
        }
      })
    },
    [
      attachments,
      editSession,
      interactionMode,
      onSubmit,
      permissionMode,
      reasoningEffort,
      selectedModelId,
      sendState.sendButtonDisabled,
      setAttachments,
      setDraft,
    ]
  )

  const steerHeadHandler = useMemo(() => {
    if (queuedMessages.length === 0) return undefined
    if (isWorking && queueSteerDisabled) return undefined
    if (onSteerHeadQueued) return () => onSteerHeadQueued()
    if (onSendQueuedNow) {
      const head = queuedMessages[0]
      return head ? () => onSendQueuedNow(head.id) : undefined
    }
    return undefined
  }, [
    isWorking,
    onSendQueuedNow,
    onSteerHeadQueued,
    queueSteerDisabled,
    queuedMessages,
  ])

  const steerChord = useSteerChordPreview(
    rootRef,
    {
      alternateSend: sendState.alternateSend,
      hasDraft: sendState.hasDraft,
      chordSteersHead: sendState.chordSteersHead,
    },
    steerHeadHandler,
    () => triggerSend({ alternate: true }),
    pickerOpen
  )

  const focusComposer = useCallback(() => {
    textareaRef.current?.focus()
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      focus: focusComposer,
      setDraft,
      appendText: (text: string) => {
        const prev = draftRef.current.trimEnd()
        setDraft(prev ? `${prev}\n\n${text}` : text)
      },
      submit: () => triggerSend(),
    }),
    [focusComposer, setDraft, triggerSend]
  )

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      // Never intercept keys during active IME composition
      if (
        isComposingRef.current ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229
      ) {
        return
      }

      if (pickerOpen) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActivePickerIndex(
            (idx) => (idx + 1) % pickerItems.length
          )
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActivePickerIndex(
            (idx) => (idx - 1 + pickerItems.length) % pickerItems.length
          )
          return
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          const picked = pickerItems[selectedPickerIndex]
          if (picked) {
            event.preventDefault()
            pickSuggestion(picked)
            return
          }
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          setDismissedPickerDraft(draft)
          return
        }
      }

      // Shift+Tab toggles Plan mode (Orca / Claude Code / Codex convention)
      if (
        event.key === 'Tab' &&
        event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !interactionModeDisabled
      ) {
        event.preventDefault()
        setInteractionMode(interactionMode === 'plan' ? 'default' : 'plan')
        return
      }

      // Cmd/Ctrl+Shift+Enter steers head queued message immediately
      if (
        event.key === 'Enter' &&
        event.shiftKey &&
        (event.metaKey || event.ctrlKey) &&
        steerHeadHandler
      ) {
        event.preventDefault()
        steerHeadHandler()
        return
      }

      // Cmd/Ctrl+Enter triggers alternate send (Steer <-> Queue) or steers head when empty
      if (
        event.key === 'Enter' &&
        !event.shiftKey &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault()
        if (!sendState.hasDraft && sendState.chordSteersHead && steerHeadHandler) {
          steerHeadHandler()
          return
        }
        if (sendState.hasDraft && sendState.alternateSend) {
          triggerSend({ alternate: true })
          return
        }
        triggerSend()
        return
      }

      // A phone keyboard needs Return for multiline drafts. Its Send button stays visible.
      if (event.key === 'Enter' && !event.shiftKey && !window.matchMedia('(pointer: coarse)').matches) {
        event.preventDefault()
        triggerSend()
        return
      }

      // Escape closes open popovers first, cancels edit session, or stops active turn when empty
      if (event.key === 'Escape') {
        if (
          typeof document !== 'undefined' &&
          document.querySelector('[data-slot="popover-content"]')
        ) {
          return
        }
        if (editSession) {
          event.preventDefault()
          editSession.onCancel()
          return
        }
        if (isWorking && !sendState.hasDraft && onStop && canStop && !isStopping) {
          event.preventDefault()
          onStop()
          return
        }
      }

      // ArrowUp / ArrowDown recalls sent history when caret is at boundary
      const history = sentHistoryRef.current
      if (history.length > 0 && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
        const el = event.currentTarget
        if (
          event.key === 'ArrowUp' &&
          el.selectionStart === 0 &&
          el.selectionEnd === 0 &&
          (draft === '' || historyIndexRef.current >= 0)
        ) {
          event.preventDefault()
          if (historyIndexRef.current === -1) {
            savedLiveDraftRef.current = draft
            historyIndexRef.current = history.length - 1
          } else if (historyIndexRef.current > 0) {
            historyIndexRef.current -= 1
          }
          const recalled = history[historyIndexRef.current]
          if (recalled !== undefined) setDraft(recalled)
          return
        }
        if (
          event.key === 'ArrowDown' &&
          historyIndexRef.current >= 0 &&
          el.selectionStart === draft.length
        ) {
          event.preventDefault()
          if (historyIndexRef.current < history.length - 1) {
            historyIndexRef.current += 1
            const recalled = history[historyIndexRef.current]
            if (recalled !== undefined) setDraft(recalled)
          } else {
            historyIndexRef.current = -1
            setDraft(savedLiveDraftRef.current)
          }
        }
      }
    },
    [
      canStop,
      draft,
      editSession,
      interactionMode,
      interactionModeDisabled,
      isStopping,
      isWorking,
      pickerItems,
      pickerOpen,
      pickSuggestion,
      selectedPickerIndex,
      onStop,
      sendState.alternateSend,
      sendState.chordSteersHead,
      sendState.hasDraft,
      setDraft,
      setInteractionMode,
      steerHeadHandler,
      triggerSend,
    ]
  )

  const resolvedPlaceholder =
    placeholder ??
    (editSession
      ? 'Edit message'
      : interactionMode === 'goal'
        ? 'Describe your goal, define measurable outcomes for best results'
        : interactionMode === 'plan'
          ? `Plan changes with ${agentId}…`
          : messageTargetName
            ? `Message ${messageTargetName}`
            : `Message ${agentId}…`)

  const attachControl = customAttachControl ?? (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            data-testid="prompt-upload-trigger"
            aria-label="Attach file"
            disabled={attachDisabled || disabled}
            onClick={() => {
              if (onOpenAttachmentPicker) {
                onOpenAttachmentPicker()
              } else {
                fileInputRef.current?.click()
              }
            }}
            className="ucu:text-muted-foreground ucu:hover:text-foreground"
          >
            <Plus className="ucu:size-4" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          Attach file
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )

  const dictationLabel = activeDictating ? 'Stop dictation' : 'Start dictation'
  const dictationControl = (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant={activeDictating ? 'secondary' : 'ghost'}
            size="icon-sm"
            data-testid="composer-dictate-button"
            aria-label={dictationLabel}
            disabled={effectiveDictationDisabled}
            onClick={isDictationHoldMode ? undefined : handleDictationToggle}
            onPointerDown={(event) => {
              if (!isDictationHoldMode || effectiveDictationDisabled) return
              event.preventDefault()
              onDictationHoldStart?.()
            }}
            onPointerUp={() => {
              if (isDictationHoldMode && !effectiveDictationDisabled) {
                onDictationHoldEnd?.()
              }
            }}
            onPointerCancel={() => {
              if (isDictationHoldMode && !effectiveDictationDisabled) {
                onDictationHoldEnd?.()
              }
            }}
            className={cn(
              'ucu:text-muted-foreground ucu:hover:text-foreground',
              activeDictating &&
                'ucu:bg-[color-mix(in_srgb,var(--noop-thread-accent,var(--chat-accent))_14%,transparent)] ucu:text-[var(--noop-thread-accent,var(--chat-accent))] ucu:hover:text-[var(--noop-thread-accent,var(--chat-accent))]'
            )}
          >
            {activeDictating ? (
              <Square className="ucu:size-3.5 ucu:fill-current" aria-hidden="true" />
            ) : (
              <Mic className="ucu:size-4" aria-hidden="true" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {dictationLabel}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )

  const leftControls: UnifiedComposerControl[] = [
    ...(showAttachButton
      ? [{ id: 'attach', priority: 6, content: attachControl }]
      : []),
    ...(showPermissionPicker
      ? [
          {
            id: 'permissions',
            priority: 5,
            content: (
              <UnifiedPermissionModePicker
                current={permissionMode}
                modes={supportedPermissionModes}
                agentId={agentId}
                disabled={permissionDisabled || disabled}
                onSelect={setPermissionMode}
              />
            ),
          },
        ]
      : []),
    ...(interactionMode === 'plan'
      ? [
          {
            id: 'plan',
            priority: 4,
            content: (
              <UnifiedComposerPlanChip
                disabled={interactionModeDisabled || disabled}
                onExit={() => {
                  setInteractionMode('default')
                  focusComposer()
                }}
              />
            ),
          },
        ]
      : []),
    ...(interactionMode === 'goal'
      ? [
          {
            id: 'goal',
            priority: 4,
            content: (
              <UnifiedComposerGoalChip
                disabled={interactionModeDisabled || disabled}
                onExit={() => {
                  setInteractionMode('default')
                  focusComposer()
                }}
              />
            ),
          },
        ]
      : []),
  ]

  const rightControls: UnifiedComposerControl[] = [
    ...(showModelControls && (models.length > 0 || harnesses.length > 0) && onModelChange
      ? [
          {
            id: 'model',
            content: (
              <UnifiedModelOptionPicker
                agentId={agentId}
                harnesses={harnesses}
                onSelectHarness={onAgentChange}
                models={models}
                selectedModelId={selectedModelId}
                onSelectModel={onModelChange}
                modelSelectionDisabled={modelSelectionDisabled || disabled}
                modelDisabledReason={modelDisabledReason}
                reasoningEffort={reasoningEffort}
                reasoningOptions={reasoningOptions}
                onSelectReasoningEffort={onReasoningEffortChange}
                interactionMode={interactionMode}
                supportsGoalMode={supportsGoalMode}
                onSelectInteractionMode={
                  onInteractionModeChange ? setInteractionMode : undefined
                }
                interactionModeDisabled={interactionModeDisabled || disabled}
                focusComposer={focusComposer}
              />
            ),
          },
        ]
      : []),
    ...(resolvedContextUsage
      ? [
          {
            id: 'context',
            priority: 0,
            content: <UnifiedContextUsageRing usage={resolvedContextUsage} />,
          },
        ]
      : []),
    ...(showDictation
      ? [{ id: 'dictation', priority: 2, content: dictationControl }]
      : []),
    ...(editSession
      ? [
          {
            id: 'cancel',
            priority: 3,
            content: (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={editSession.onCancel}
              >
                Cancel
              </Button>
            ),
          },
        ]
      : []),
  ]

  const sendHint =
    sendState.sendBlockedReason ??
    (!sendState.stops && sendState.alternateSend
      ? sendState.alternateSend === 'steer'
        ? `${getSubmitChordShortcutLabel()} to steer`
        : `${getSubmitChordShortcutLabel()} to queue`
      : null)

  const steerPreview = steerChord.preview
  const steerPreviewLabel =
    steerPreview === 'queue'
      ? 'Queue'
      : steerPreview === 'steer'
        ? 'Steer'
        : 'Steer queued'

  const handlePrimaryClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    // Orca guard: ignore double-click's 2nd press after Send flips to Stop
    if (event.detail > 1) return
    if (sendState.stops) {
      onStop?.()
    } else {
      triggerSend()
    }
  }

  const coreActionButton = editSession ? (
    <Button
      type="button"
      size="sm"
      aria-label="Save"
      disabled={sendState.sendButtonDisabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={handlePrimaryClick}
    >
      <Save className="ucu:size-3.5" aria-hidden="true" />
      <span>Save</span>
    </Button>
  ) : sendState.stops ? (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      data-testid={stopTestId}
      data-native-chat-critical-action="stop"
      aria-label={
        isStopping ? 'Stopping…' : (stopLabel ?? 'Stop the agent')
      }
      disabled={sendState.sendButtonDisabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={handlePrimaryClick}
      className="ucu:size-8 ucu:rounded-full"
    >
      <Square className="ucu:size-3.5 ucu:fill-current" aria-hidden="true" />
    </Button>
  ) : sendState.primaryAction === 'steer' ||
    sendState.primaryAction === 'queue' ? (
    <Button
      type="button"
      variant="default"
      size="sm"
      data-testid={submitTestId}
      data-response-in-flight={isWorking ? 'true' : 'false'}
      aria-label={
        sendState.primaryAction === 'steer' ? 'Steer message' : 'Queue message'
      }
      disabled={sendState.sendButtonDisabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={handlePrimaryClick}
      className="ucu:h-8 ucu:gap-1.5 ucu:rounded-full ucu:px-3 ucu:text-xs ucu:bg-[var(--noop-thread-accent,var(--chat-accent))] ucu:text-[var(--noop-thread-accent-fg,var(--chat-accent-fg))] ucu:hover:bg-[color-mix(in_srgb,var(--noop-thread-accent,var(--chat-accent))_90%,transparent)]"
      {...submitDataAttributes}
    >
      {sendState.primaryAction === 'steer' ? (
        <CornerDownRight className="ucu:size-3.5" aria-hidden="true" />
      ) : (
        <ListEnd className="ucu:size-3.5" aria-hidden="true" />
      )}
      <span>{sendState.primaryAction === 'steer' ? 'Steer' : 'Queue'}</span>
    </Button>
  ) : (
    <Button
      type="button"
      variant="default"
      size="icon"
      data-testid={submitTestId}
      data-submit-status={isWorking ? 'streaming' : 'ready'}
      data-response-in-flight={isWorking ? 'true' : 'false'}
      aria-label={sendState.sendBlockedReason ?? 'Send'}
      disabled={sendState.sendButtonDisabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={handlePrimaryClick}
      className="ucu:size-8 ucu:rounded-full ucu:bg-[var(--noop-thread-accent,var(--chat-accent))] ucu:text-[var(--noop-thread-accent-fg,var(--chat-accent-fg))] ucu:hover:bg-[color-mix(in_srgb,var(--noop-thread-accent,var(--chat-accent))_90%,transparent)]"
      {...submitDataAttributes}
    >
      <ArrowUp className="ucu:size-4" aria-hidden="true" />
    </Button>
  )

  const primarySlot =
    steerPreview &&
    !editSession &&
    (steerPreview === 'steer-queued' || !sendState.sendButtonDisabled) ? (
      <Button
        type="button"
        size="sm"
        data-native-chat-steer-preview={steerPreview}
        aria-label={steerPreviewLabel}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          if (event.detail <= 1) steerChord.runPreview()
        }}
        className="ucu:h-8 ucu:gap-1.5 ucu:rounded-full ucu:px-3 ucu:text-xs"
      >
        {steerPreview === 'queue' ? (
          <ListEnd className="ucu:size-3.5" aria-hidden="true" />
        ) : (
          <CornerDownRight className="ucu:size-3.5" aria-hidden="true" />
        )}
        <span>{steerPreviewLabel}</span>
      </Button>
    ) : sendHint ? (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="ucu:inline-flex">{coreActionButton}</span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {sendHint}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    ) : (
      coreActionButton
    )

  const draftTextClassName = cn(
    'ucu:px-2 ucu:py-1.5 ucu:text-sm ucu:leading-relaxed ucu:whitespace-pre-wrap ucu:[overflow-wrap:break-word] ucu:pointer-coarse:text-base',
    variant === 'standalone' && 'ucu:text-base ucu:leading-7',
    // Leave room for the skill icon on wrapped lines as well as between words.
    skillReferences.length > 0 && 'ucu:pl-[calc(0.5rem+0.3em)] ucu:[word-spacing:.28em]'
  )

  return (
    <div
      ref={rootRef}
      data-composer-field=""
      className={cn('ucu:relative ucu:min-w-0 ucu:w-full', className)}
    >
      {!customAttachControl && !onOpenAttachmentPicker ? (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={attachAccept}
          onChange={handleFileInputChange}
          tabIndex={-1}
          className="ucu:pointer-events-none ucu:fixed ucu:-top-4 ucu:-left-4 ucu:size-0.5 ucu:opacity-0"
        />
      ) : null}

      {pickerOpen ? (
        <div
          id={pickerId}
          role="listbox"
          aria-label={skillTrigger ? 'Skills' : 'Slash commands'}
          data-testid={skillTrigger ? 'composer-skill-menu' : 'composer-slash-menu'}
          className="ucu:mb-1.5 ucu:max-h-56 ucu:overflow-y-auto ucu:rounded-xl ucu:border ucu:bg-popover ucu:p-1 ucu:text-popover-foreground ucu:shadow-lg"
        >
          {pickerItems.map((item, index) => {
            const active = index === selectedPickerIndex
            return (
              <button
                key={item.id}
                id={`${pickerId}-option-${index}`}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={active}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickSuggestion(item)}
                className={cn(
                  'ucu:flex ucu:w-full ucu:cursor-pointer ucu:rounded-lg ucu:px-2.5 ucu:py-1.5 ucu:text-left ucu:text-xs ucu:transition-colors',
                  'skill' in item ? 'ucu:items-center ucu:gap-2' : 'ucu:items-baseline ucu:justify-between ucu:gap-3',
                  'skill' in item
                    ? active
                      ? 'ucu:bg-[color-mix(in_srgb,var(--noop-thread-accent,var(--chat-accent))_14%,transparent)]'
                      : 'ucu:hover:bg-[color-mix(in_srgb,var(--noop-thread-accent,var(--chat-accent))_8%,transparent)]'
                    : active ? 'ucu:bg-accent ucu:text-foreground' : 'ucu:hover:bg-accent/60'
                )}
              >
                {'skill' in item ? (
                  <SkillIcon className={cn('ucu:size-3.5 ucu:shrink-0', skillAccent)} />
                ) : null}
                <span className={cn('ucu:min-w-0 ucu:truncate ucu:font-medium', 'slashCommand' in item && 'ucu:font-mono')}>
                  {item.label}
                </span>
                <span className="ucu:ml-auto ucu:truncate ucu:text-[11px] ucu:text-muted-foreground">
                  {item.description}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}

      {notices}

      {queuedMessages.length > 0 && onSendQueuedNow && onRemoveQueued ? (
        <UnifiedPromptQueue
          items={queuedMessages}
          busy={isWorking}
          disabled={queueDisabled}
          steerDisabled={queueSteerDisabled}
          pendingId={queuePendingId}
          sideNotePendingId={queueSideNotePendingId}
          highlightHeadForSteerChord={steerPreview === 'steer-queued'}
          onSendNow={onSendQueuedNow}
          onRemove={onRemoveQueued}
          onEdit={onEditQueued}
          onSideNote={onSideNoteQueued}
          onReorder={onReorderQueued}
        />
      ) : null}

      <form
        data-testid={dataTestId}
        {...rootDataAttributes}
        onSubmit={(event) => {
          event.preventDefault()
          triggerSend()
        }}
        onDragOver={(event) => {
          if (event.dataTransfer?.types.includes('Files')) {
            event.preventDefault()
            setIsDraggingOver(true)
          }
        }}
        onDragLeave={() => setIsDraggingOver(false)}
        onDrop={handleDrop}
        className={cn(
          'ucu:group/composer ucu:w-full ucu:rounded-xl ucu:border ucu:border-composer-border ucu:bg-composer ucu:p-1.5 ucu:shadow-xs ucu:transition-colors ucu:focus-within:border-composer-focus',
          variant === 'standalone' && 'ucu:rounded-2xl ucu:p-2.5 ucu:shadow-md',
          isDraggingOver && 'ucu:border-primary ucu:ring-2 ucu:ring-primary/20',
          disabled && 'ucu:opacity-65',
          cardClassName
        )}
      >
        {leadingContent}

        {!leadingContent && attachments.length > 0 ? (
          <div className="ucu:mb-1.5 ucu:flex ucu:flex-wrap ucu:gap-2 ucu:px-1.5 ucu:pt-1.5">
            {attachments.map((attachment, index) => {
              const isImage = attachment.mediaType.startsWith('image/')
              const src = attachment.previewUrl ?? attachment.url
              return isImage ? (
                <div
                  key={attachment.id}
                  className="ucu:relative ucu:size-14 ucu:shrink-0"
                >
                  <div className="ucu:flex ucu:size-full ucu:items-center ucu:justify-center ucu:overflow-hidden ucu:rounded-md ucu:border ucu:border-border ucu:bg-background">
                    <img
                      src={src}
                      alt={attachment.name}
                      className={cn(
                        'ucu:size-full ucu:object-cover',
                        attachment.pending && 'ucu:opacity-50'
                      )}
                    />
                    {attachment.pending ? (
                      <span className="ucu:absolute ucu:inset-0 ucu:flex ucu:items-center ucu:justify-center ucu:bg-background/40">
                        <LoaderCircle className="ucu:size-4 ucu:animate-spin ucu:text-muted-foreground" />
                      </span>
                    ) : null}
                  </div>
                  <span
                    aria-hidden="true"
                    className="ucu:pointer-events-none ucu:absolute ucu:bottom-0.5 ucu:left-0.5 ucu:rounded-full ucu:bg-background/85 ucu:px-1 ucu:text-[10px] ucu:font-medium ucu:tabular-nums ucu:text-foreground"
                  >
                    #{index + 1}
                  </span>
                  <button
                    type="button"
                    aria-label="Remove image"
                    onClick={() =>
                      setAttachments(
                        attachments.filter((item) => item.id !== attachment.id)
                      )
                    }
                    className="ucu:absolute ucu:-top-1.5 ucu:-right-1.5 ucu:flex ucu:size-4 ucu:cursor-pointer ucu:items-center ucu:justify-center ucu:rounded-full ucu:border ucu:border-border ucu:bg-background ucu:text-muted-foreground ucu:shadow-xs ucu:hover:bg-accent ucu:hover:text-foreground"
                  >
                    <X className="ucu:size-3" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div
                  key={attachment.id}
                  className="ucu:relative ucu:flex ucu:h-12 ucu:max-w-52 ucu:shrink-0 ucu:items-center ucu:gap-2 ucu:rounded-md ucu:border ucu:border-border ucu:bg-background ucu:px-2.5 ucu:pr-6 ucu:text-xs"
                >
                  {attachment.pending ? (
                    <LoaderCircle className="ucu:size-4 ucu:shrink-0 ucu:animate-spin ucu:text-muted-foreground" />
                  ) : (
                    <FileText className="ucu:size-4 ucu:shrink-0 ucu:text-muted-foreground" />
                  )}
                  <span className="ucu:truncate ucu:text-foreground">
                    {attachment.name}
                  </span>
                  <button
                    type="button"
                    aria-label="Remove file"
                    onClick={() =>
                      setAttachments(
                        attachments.filter((item) => item.id !== attachment.id)
                      )
                    }
                    className="ucu:absolute ucu:-top-1.5 ucu:-right-1.5 ucu:flex ucu:size-4 ucu:cursor-pointer ucu:items-center ucu:justify-center ucu:rounded-full ucu:border ucu:border-border ucu:bg-background ucu:text-muted-foreground ucu:shadow-xs ucu:hover:bg-accent ucu:hover:text-foreground"
                  >
                    <X className="ucu:size-3" aria-hidden="true" />
                  </button>
                </div>
              )
            })}
          </div>
        ) : null}

        <div className="ucu:relative">
          {skillReferences.length > 0 ? (
            <div
              ref={mirrorRef}
              aria-hidden="true"
              className={cn(
                'ucu:pointer-events-none ucu:absolute ucu:inset-0 ucu:overflow-hidden ucu:text-foreground',
                draftTextClassName
              )}
            >
              {skillReferences.map(({ start, end }, index) => (
                <span key={start}>
                  {draft.slice(skillReferences[index - 1]?.end ?? 0, start)}
                  <span data-skill-token="" className={skillAccent}>
                    {/* Keep the raw sigil's advance in sync with the textarea. */}
                    <span className="ucu:relative ucu:text-transparent">
                      $
                      <SkillIcon className={cn(
                        'ucu:absolute ucu:right-[.2em] ucu:top-[55%] ucu:size-[.72em] ucu:-translate-y-1/2',
                        skillAccent
                      )} />
                    </span>
                    {draft.slice(start + 1, end)}
                  </span>
                </span>
              ))}
              {draft.slice(skillReferences.at(-1)!.end)}
              {draft.endsWith('\n') ? '\u200b' : null}
            </div>
          ) : null}
          <textarea
            ref={textareaRef}
            name="message"
            rows={1}
            value={draft}
            disabled={disabled}
            placeholder={emptyOverlay ? '' : resolvedPlaceholder}
            aria-label={textareaAriaLabel ?? resolvedPlaceholder}
            aria-expanded={pickerOpen || undefined}
            aria-controls={pickerOpen ? pickerId : undefined}
            aria-activedescendant={pickerOpen ? `${pickerId}-option-${selectedPickerIndex}` : undefined}
            data-testid={textareaTestId}
            onCompositionStart={() => {
              isComposingRef.current = true
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false
            }}
            onChange={(event) => {
              setDismissedPickerDraft(null)
              setActivePickerIndex(0)
              if (skills?.length) setCaret(event.target.selectionEnd)
              setDraft(event.target.value)
            }}
            onSelect={skills?.length ? (event) => {
              const { selectionStart, selectionEnd } = event.currentTarget
              setCaret(selectionStart === selectionEnd ? selectionEnd : null)
            } : undefined}
            onBlur={skills?.length ? () => setCaret(null) : undefined}
            onScroll={(event) => {
              if (mirrorRef.current) mirrorRef.current.scrollTop = event.currentTarget.scrollTop
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            style={{ fieldSizing: 'content', minHeight, maxHeight }}
            className={cn(
              'ucu:relative ucu:block ucu:w-full ucu:resize-none ucu:bg-transparent ucu:outline-none ucu:placeholder:text-muted-foreground ucu:disabled:cursor-not-allowed',
              draftTextClassName,
              skillReferences.length ? 'ucu:text-transparent ucu:caret-foreground ucu:selection:text-transparent' : 'ucu:text-foreground'
            )}
          />
          {!draft && emptyOverlay}
        </div>

        {bannerContent}

        {variant === 'launch' ? (
          <div className="ucu:flex ucu:w-full ucu:items-center ucu:justify-between ucu:px-1 ucu:pt-0.5">
            {showAttachButton ? attachControl : <span />}
            {showDictation ? dictationControl : null}
          </div>
        ) : (
          <div className="ucu:px-0.5 ucu:pt-0.5">
            <UnifiedComposerToolbar
              left={leftControls}
              right={rightControls}
              primary={primarySlot}
              focusComposer={focusComposer}
            />
          </div>
        )}
      </form>

      {workspaceFooter}
    </div>
  )
})
