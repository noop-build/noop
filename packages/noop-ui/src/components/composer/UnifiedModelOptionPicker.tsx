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
      className="ucu:flex ucu:shrink-0 ucu:items-center ucu:gap-1 ucu:text-muted-foreground"
      data-testid="chat-model-capabilities"
    >
      {badges.map((badge) => {
        const Icon = CAPABILITY_ICONS[badge.key]
        return Icon ? (
          <span
            key={badge.key}
            title={badge.title}
            className="ucu:inline-flex ucu:size-4 ucu:items-center ucu:justify-center"
          >
            <Icon className="ucu:size-3" aria-hidden="true" />
            <span className="ucu:sr-only">{badge.label}</span>
          </span>
        ) : (
          <span
            key={badge.key}
            title={badge.title}
            className="ucu:rounded-sm ucu:bg-muted ucu:px-1 ucu:py-px ucu:text-[10px] ucu:leading-4 ucu:tabular-nums"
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
          className="ucu:max-w-64 ucu:min-w-0 ucu:gap-1.5 ucu:px-2 ucu:text-xs ucu:font-normal ucu:text-muted-foreground ucu:hover:text-foreground"
        >
          <span
            data-composer-label=""
            className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1.5"
          >
            {activeModel?.icon ??
              activeHarness?.icon ?? (
                <LocalAgentIcon
                  agentId={agentId as AgentHarnessId}
                  size={13}
                />
              )}
            <span
              className="ucu:truncate ucu:font-medium ucu:text-foreground"
              data-testid="chat-model-settings-model-summary"
            >
              {modelLabel}
            </span>
            {effortLabel ? (
              <span
                className="ucu:shrink-0 ucu:text-muted-foreground"
                data-testid="chat-model-settings-effort-summary"
              >
                {effortLabel}
              </span>
            ) : null}
            <ChevronDown className="ucu:size-3 ucu:shrink-0 ucu:opacity-70" aria-hidden="true" />
          </span>
          <span data-composer-compact-icon="" className="ucu:hidden" aria-hidden="true">
            <SlidersHorizontal className="ucu:size-3.5 ucu:pointer-coarse:@min-[21rem]/chat:hidden" />
            <span className="ucu:hidden ucu:max-w-24 ucu:truncate ucu:font-medium ucu:pointer-coarse:@min-[21rem]/chat:block">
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
        className="ucu:flex ucu:w-84 ucu:max-w-[calc(100vw-24px)] ucu:flex-col ucu:gap-0 ucu:overflow-hidden ucu:p-0"
        onCloseAutoFocus={(event) => {
          if (focusComposer) {
            event.preventDefault()
            focusComposer()
          }
        }}
      >
        {harnesses.length > 1 && onSelectHarness ? (
          <div className="ucu:border-b ucu:border-border-subtle ucu:p-2">
            <div className="ucu:mb-1.5 ucu:px-1 ucu:text-xs ucu:font-medium ucu:text-muted-foreground">
              Agent harness
            </div>
            <div className="ucu:flex ucu:flex-wrap ucu:gap-1">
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
                      'ucu:inline-flex ucu:h-7 ucu:cursor-pointer ucu:items-center ucu:gap-1.5 ucu:rounded-md ucu:border ucu:px-2 ucu:text-xs ucu:transition-colors ucu:disabled:cursor-not-allowed ucu:disabled:opacity-45',
                      selected
                        ? 'ucu:border-primary/40 ucu:bg-accent ucu:font-medium ucu:text-foreground'
                        : 'ucu:border-transparent ucu:bg-muted/50 ucu:text-muted-foreground ucu:hover:bg-accent/70 ucu:hover:text-foreground'
                    )}
                  >
                    {harness.icon ?? (
                      <LocalAgentIcon
                        agentId={harness.id as AgentHarnessId}
                        size={13}
                      />
                    )}
                    <span className="ucu:truncate">{harness.label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}

        {models.length > 0 ? (
          <div className="ucu:flex ucu:flex-col">
            {models.length > 4 ? (
              <div className="ucu:flex ucu:items-center ucu:gap-2 ucu:border-b ucu:border-border-subtle ucu:px-3 ucu:py-2">
                <Search className="ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search models…"
                  aria-label="Search models"
                  className="ucu:min-w-0 ucu:flex-1 ucu:bg-transparent ucu:text-xs ucu:text-foreground ucu:outline-none ucu:placeholder:text-muted-foreground"
                />
              </div>
            ) : null}
            {modelSelectionDisabled && modelDisabledReason ? (
              <div className="ucu:px-3 ucu:py-1.5 ucu:text-[11px] ucu:text-muted-foreground">
                {modelDisabledReason}
              </div>
            ) : null}
            <div
              role="listbox"
              aria-label="Models"
              className="ucu:max-h-56 ucu:space-y-0.5 ucu:overflow-y-auto ucu:p-1"
            >
              {filteredModels.length === 0 ? (
                <div className="ucu:px-3 ucu:py-4 ucu:text-center ucu:text-xs ucu:text-muted-foreground">
                  No models match your search.
                </div>
              ) : (
                modelGroups.map((group) => (
                  <div
                    key={group.label ?? ''}
                    role={group.label ? 'group' : undefined}
                    aria-label={group.label ?? undefined}
                    className="ucu:space-y-0.5"
                  >
                    {group.label ? (
                      <div className="ucu:px-2.5 ucu:pt-1.5 ucu:pb-0.5 ucu:text-[11px] ucu:font-medium ucu:text-muted-foreground">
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
                              'ucu:flex ucu:min-h-8 ucu:w-full ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-md ucu:px-2.5 ucu:py-1.5 ucu:text-left ucu:text-xs ucu:transition-colors ucu:hover:bg-accent ucu:focus-visible:bg-accent ucu:focus-visible:outline-none ucu:disabled:cursor-not-allowed ucu:disabled:opacity-45',
                              current && 'ucu:bg-accent/60 ucu:font-medium ucu:text-foreground'
                            )}
                          >
                            {choice.icon ? (
                              <span className="ucu:shrink-0">{choice.icon}</span>
                            ) : null}
                            <div className="ucu:min-w-0 ucu:flex-1">
                              <div className="ucu:truncate ucu:text-foreground">
                                {choice.label}
                              </div>
                              {choice.description ? (
                                <div className="ucu:truncate ucu:text-[11px] ucu:font-normal ucu:text-muted-foreground">
                                  {choice.description}
                                </div>
                              ) : null}
                            </div>
                            {choice.isDefault ? (
                              <span className="ucu:shrink-0 ucu:text-[10px] ucu:text-muted-foreground">
                                Default
                              </span>
                            ) : null}
                            <ModelCapabilityBadges capabilities={choice.capabilities} />
                            {choice.badge ? (
                              <span className="ucu:shrink-0">{choice.badge}</span>
                            ) : null}
                            <span className="ucu:flex ucu:size-3.5 ucu:shrink-0 ucu:items-center ucu:justify-center">
                              {current ? (
                                <Check className="ucu:size-3.5 ucu:text-foreground" aria-hidden="true" />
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
          <div className="ucu:space-y-1.5 ucu:border-t ucu:border-border-subtle ucu:p-2">
            {reasoningOptions.length > 0 && onSelectReasoningEffort ? (
              <div className="ucu:flex ucu:items-center ucu:justify-between ucu:gap-2 ucu:px-1">
                <span className="ucu:text-xs ucu:text-muted-foreground">Effort</span>
                <div
                  role="radiogroup"
                  aria-label="Reasoning effort"
                  className="ucu:inline-flex ucu:items-center ucu:gap-0.5 ucu:rounded-md ucu:bg-muted ucu:p-0.5"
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
                          'ucu:cursor-pointer ucu:rounded-sm ucu:px-2 ucu:py-0.5 ucu:text-[11px] ucu:transition-colors ucu:pointer-coarse:min-h-9 ucu:pointer-coarse:min-w-10 ucu:pointer-coarse:text-xs',
                          active
                            ? 'ucu:bg-background ucu:font-medium ucu:text-foreground ucu:shadow-2xs'
                            : 'ucu:text-muted-foreground ucu:hover:text-foreground'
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
              <div className="ucu:flex ucu:items-center ucu:justify-between ucu:gap-2 ucu:px-1">
                <span className="ucu:text-xs ucu:text-muted-foreground">Mode</span>
                <div
                  role="radiogroup"
                  aria-label="Conversation mode"
                  className="ucu:inline-flex ucu:items-center ucu:gap-0.5 ucu:rounded-md ucu:bg-muted ucu:p-0.5"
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
                          'ucu:cursor-pointer ucu:rounded-sm ucu:px-2 ucu:py-0.5 ucu:text-[11px] ucu:transition-colors ucu:pointer-coarse:min-h-9 ucu:pointer-coarse:min-w-10 ucu:pointer-coarse:text-xs ucu:disabled:opacity-45',
                          active
                            ? 'ucu:bg-background ucu:font-medium ucu:text-foreground ucu:shadow-2xs'
                            : 'ucu:text-muted-foreground ucu:hover:text-foreground'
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
