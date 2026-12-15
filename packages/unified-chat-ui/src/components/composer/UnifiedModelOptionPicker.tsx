import { memo, useMemo, useRef, useState, type ReactNode } from 'react'
import type { HarnessModelCapabilities } from '@noop-build/agent-runtime-contracts'
import {
  Brain,
  Check,
  ChevronDown,
  Eye,
  Search,
  SlidersHorizontal,
  Wrench,
} from 'lucide-react'
import { Button } from '../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { LocalAgentIcon } from '../LocalAgentIcon'
import type { AgentHarnessId } from '../../catalog'
import type { ComposerInteractionMode } from '../../composer-model'
import {
  groupModelChoicesByProvider,
  modelCapabilityBadges,
  type ModelCapabilityBadge,
} from '../../harness-model-catalog'
import { cn } from '../../lib/utils'

export type ComposerHarnessChoice = {
  id: string
  label: string
  disabled?: boolean
  disabledReason?: string | null
  icon?: ReactNode
}

export type ComposerModelChoice = {
  id: string
  label: string
  description?: string
  harnessId?: string
  isDefault?: boolean
  disabled?: boolean
  badge?: ReactNode
  icon?: ReactNode
  /** Provider within the harness; rows are grouped by it when a harness lists several. */
  group?: string
  /** From the model catalog; rendered as small capability badges. */
  capabilities?: HarnessModelCapabilities
}

const CAPABILITY_ICONS: Partial<Record<ModelCapabilityBadge['key'], typeof Brain>> = {
  reasoning: Brain,
  images: Eye,
  tools: Wrench,
}

function ModelCapabilityBadges({
  capabilities,
}: {
  capabilities: HarnessModelCapabilities | undefined
}) {
  const badges = modelCapabilityBadges(capabilities)
  if (badges.length === 0) return null
  return (
    <span
      className="flex shrink-0 items-center gap-1 text-muted-foreground"
      data-testid="chat-model-capabilities"
    >
      {badges.map((badge) => {
        const Icon = CAPABILITY_ICONS[badge.key]
        return Icon ? (
          <span
            key={badge.key}
            title={badge.title}
            className="inline-flex size-4 items-center justify-center"
          >
            <Icon className="size-3" aria-hidden="true" />
            <span className="sr-only">{badge.label}</span>
          </span>
        ) : (
          <span
            key={badge.key}
            title={badge.title}
            className="rounded-sm bg-muted px-1 py-px text-[10px] leading-4 tabular-nums"
          >
            {badge.label}
          </span>
        )
      })}
    </span>
  )
}

export type ComposerEffortChoice = {
  value: string
  label: string
  shortLabel?: string
  description?: string
}

export type UnifiedModelOptionPickerProps = {
  agentId?: string
  harnesses?: readonly ComposerHarnessChoice[]
  onSelectHarness?: (harnessId: string) => void
  models: readonly ComposerModelChoice[]
  selectedModelId: string | null
  onSelectModel: (modelId: string) => void
  modelSelectionDisabled?: boolean
  modelDisabledReason?: string | null
  reasoningEffort?: string | null
  reasoningOptions?: readonly ComposerEffortChoice[]
  onSelectReasoningEffort?: (effort: string) => void
  interactionMode?: ComposerInteractionMode
  supportsGoalMode?: boolean
  onSelectInteractionMode?: (mode: ComposerInteractionMode) => void
  interactionModeDisabled?: boolean
  openRequestEpoch?: number
  focusComposer?: () => void
}

export const UnifiedModelOptionPicker = memo(function UnifiedModelOptionPicker({
  agentId = 'codex',
  harnesses = [],
  onSelectHarness,
  models,
  selectedModelId,
  onSelectModel,
  modelSelectionDisabled = false,
  modelDisabledReason = null,
  reasoningEffort = null,
  reasoningOptions = [],
  onSelectReasoningEffort,
  interactionMode = 'default',
  supportsGoalMode = false,
  onSelectInteractionMode,
  interactionModeDisabled = false,
  focusComposer,
}: UnifiedModelOptionPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const activeModel = useMemo(
    () =>
      models.find((m) => m.id === selectedModelId) ??
      models.find((m) => m.isDefault) ??
      models[0] ??
      null,
    [models, selectedModelId]
  )

  const activeHarness = useMemo(
    () => harnesses.find((h) => h.id === agentId) ?? null,
    [agentId, harnesses]
  )

  const activeEffort = useMemo(
    () =>
      reasoningOptions.find((opt) => opt.value === reasoningEffort) ?? null,
    [reasoningEffort, reasoningOptions]
  )

  const filteredModels = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (terms.length === 0) return models
    return models.filter((choice) => {
      const haystack = `${choice.id} ${choice.label} ${choice.description ?? ''} ${choice.group ?? ''}`.toLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
  }, [models, query])

  const modelGroups = useMemo(
    () => groupModelChoicesByProvider(filteredModels),
    [filteredModels]
  )

  const modelLabel =
    activeModel?.label ??
    (selectedModelId ? selectedModelId.split('/').at(-1) : null) ??
    activeHarness?.label ??
    agentId
  const effortLabel = activeEffort?.label ?? ''

  const accessibleName = effortLabel
    ? `Model settings: ${activeHarness?.label ?? agentId}, ${modelLabel}, effort ${effortLabel}`
    : `Model ${modelLabel}`

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={accessibleName}
          data-testid="chat-model-settings-trigger"
          className="max-w-64 min-w-0 gap-1.5 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
        >
          <span
            data-composer-label=""
            className="flex min-w-0 items-center gap-1.5"
          >
            {activeModel?.icon ??
              activeHarness?.icon ?? (
                <LocalAgentIcon
                  agentId={agentId as AgentHarnessId}
                  size={13}
                />
              )}
            <span
              className="truncate font-medium text-foreground"
              data-testid="chat-model-settings-model-summary"
            >
              {modelLabel}
            </span>
            {effortLabel ? (
              <span
                className="shrink-0 text-muted-foreground"
                data-testid="chat-model-settings-effort-summary"
              >
                {effortLabel}
              </span>
            ) : null}
            <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          </span>
          <span data-composer-compact-icon="" className="hidden" aria-hidden="true">
            <SlidersHorizontal className="size-3.5 pointer-coarse:@min-[21rem]/chat:hidden" />
            <span className="hidden max-w-24 truncate font-medium pointer-coarse:@min-[21rem]/chat:block">
              {modelLabel}
            </span>
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={8}
        collisionPadding={12}
        data-testid="chat-model-settings-popover"
        className="flex w-84 max-w-[calc(100vw-24px)] flex-col gap-0 overflow-hidden p-0"
        onCloseAutoFocus={(event) => {
          if (focusComposer) {
            event.preventDefault()
            focusComposer()
          }
        }}
      >
        {harnesses.length > 1 && onSelectHarness ? (
          <div className="border-b border-border-subtle p-2">
            <div className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
              Agent harness
            </div>
            <div className="flex flex-wrap gap-1">
              {harnesses.map((harness) => {
                const selected = harness.id === agentId
                return (
                  <button
                    key={harness.id}
                    type="button"
                    disabled={modelSelectionDisabled || harness.disabled}
                    title={harness.disabledReason ?? undefined}
                    data-testid={`chat-harness-option-${harness.id}`}
                    onClick={() => {
                      if (!harness.disabled && !modelSelectionDisabled) {
                        onSelectHarness(harness.id)
                      }
                    }}
                    className={cn(
                      'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                      selected
                        ? 'border-primary/40 bg-accent font-medium text-foreground'
                        : 'border-transparent bg-muted/50 text-muted-foreground hover:bg-accent/70 hover:text-foreground'
                    )}
                  >
                    {harness.icon ?? (
                      <LocalAgentIcon
                        agentId={harness.id as AgentHarnessId}
                        size={13}
                      />
                    )}
                    <span className="truncate">{harness.label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}

        {models.length > 0 ? (
          <div className="flex flex-col">
            {models.length > 4 ? (
              <div className="flex items-center gap-2 border-b border-border-subtle px-3 py-2">
                <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search models…"
                  aria-label="Search models"
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                />
              </div>
            ) : null}
            {modelSelectionDisabled && modelDisabledReason ? (
              <div className="px-3 py-1.5 text-[11px] text-muted-foreground">
                {modelDisabledReason}
              </div>
            ) : null}
            <div
              role="listbox"
              aria-label="Models"
              className="max-h-56 space-y-0.5 overflow-y-auto p-1"
            >
              {filteredModels.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                  No models match your search.
                </div>
              ) : (
                modelGroups.map((group) => (
                  <div
                    key={group.label ?? ''}
                    role={group.label ? 'group' : undefined}
                    aria-label={group.label ?? undefined}
                    className="space-y-0.5"
                  >
                    {group.label ? (
                      <div className="px-2.5 pt-1.5 pb-0.5 text-[11px] font-medium text-muted-foreground">
                        {group.label}
                      </div>
                    ) : null}
                    {group.choices.map((choice) => {
                        const current = choice.id === activeModel?.id
                        const disabled = modelSelectionDisabled || Boolean(choice.disabled)
                        return (
                          <button
                            key={choice.id}
                            type="button"
                            role="option"
                            aria-selected={current}
                            disabled={disabled}
                            data-testid={`chat-model-option-${choice.id}`}
                            onClick={() => {
                              if (!current && !disabled) {
                                onSelectModel(choice.id)
                                if (reasoningOptions.length === 0) {
                                  setOpen(false)
                                }
                              }
                            }}
                            className={cn(
                              'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45',
                              current && 'bg-accent/60 font-medium text-foreground'
                            )}
                          >
                            {choice.icon ? (
                              <span className="shrink-0">{choice.icon}</span>
                            ) : null}
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-foreground">
                                {choice.label}
                              </div>
                              {choice.description ? (
                                <div className="truncate text-[11px] font-normal text-muted-foreground">
                                  {choice.description}
                                </div>
                              ) : null}
                            </div>
                            {choice.isDefault ? (
                              <span className="shrink-0 text-[10px] text-muted-foreground">
                                Default
                              </span>
                            ) : null}
                            <ModelCapabilityBadges capabilities={choice.capabilities} />
                            {choice.badge ? (
                              <span className="shrink-0">{choice.badge}</span>
                            ) : null}
                            <span className="flex size-3.5 shrink-0 items-center justify-center">
                              {current ? (
                                <Check className="size-3.5 text-foreground" aria-hidden="true" />
                              ) : null}
                            </span>
                          </button>
                        )
                    })}
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}

        {(reasoningOptions.length > 0 && onSelectReasoningEffort) ||
        onSelectInteractionMode ? (
          <div className="space-y-1.5 border-t border-border-subtle p-2">
            {reasoningOptions.length > 0 && onSelectReasoningEffort ? (
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs text-muted-foreground">Effort</span>
                <div
                  role="radiogroup"
                  aria-label="Reasoning effort"
                  className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5"
                >
                  {reasoningOptions.map((opt) => {
                    const active = opt.value === reasoningEffort
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        title={opt.description ?? opt.label}
                        data-testid={`chat-reasoning-option-${opt.value}`}
                        onClick={() => {
                          onSelectReasoningEffort(opt.value)
                          setOpen(false)
                        }}
                        className={cn(
                          'cursor-pointer rounded-sm px-2 py-0.5 text-[11px] transition-colors pointer-coarse:min-h-9 pointer-coarse:min-w-10 pointer-coarse:text-xs',
                          active
                            ? 'bg-background font-medium text-foreground shadow-2xs'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {opt.shortLabel ?? opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}

            {onSelectInteractionMode ? (
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs text-muted-foreground">Mode</span>
                <div
                  role="radiogroup"
                  aria-label="Conversation mode"
                  className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5"
                >
                  {(
                    [
                      { value: 'default' as const, label: 'Build' },
                      { value: 'plan' as const, label: 'Plan' },
                      ...(supportsGoalMode
                        ? [{ value: 'goal' as const, label: 'Goal' }]
                        : []),
                    ]
                  ).map((opt) => {
                    const active = interactionMode === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={interactionModeDisabled}
                        data-testid={`chat-mode-option-${opt.value}`}
                        onClick={() => {
                          onSelectInteractionMode(opt.value)
                          setOpen(false)
                        }}
                        className={cn(
                          'cursor-pointer rounded-sm px-2 py-0.5 text-[11px] transition-colors pointer-coarse:min-h-9 pointer-coarse:min-w-10 pointer-coarse:text-xs disabled:opacity-45',
                          active
                            ? 'bg-background font-medium text-foreground shadow-2xs'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
})
