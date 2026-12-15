import { Loader2, Shuffle, Sparkles, X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { BotRecord, BotTemplate, CreateBotInput, UpdateBotPatch } from '@noop-build/agent-runtime-contracts'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Switch } from '../ui/switch'
import { Textarea } from '../ui/textarea'
import { cn } from '../../lib/utils'
import type { AgentHarnessId } from '../../catalog'
import {
  BOT_FORM_CHARTER_MAX,
  BOT_FORM_INTRO_MAX,
  CHARTER_PLACEHOLDER,
  addCapabilities,
  applyBotTemplate,
  botFormFromRecord,
  botFormToCreateInput,
  botFormToPatch,
  emptyBotForm,
  hasBotFormErrors,
  ipcErrorMessage,
  normalizeIntro,
  validateBotForm,
  type BotFormState,
} from '../../bots-ui-model'
import {
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PALETTE_IDS,
  paletteForBotId,
  randomBotPalette,
  resolveBotAvatar,
  type BotAvatarPalette,
  type BotAvatarSpec,
} from '../../bot-avatar'
import { LocalAgentIcon } from '../LocalAgentIcon'
import { usePortalContainer } from '../ui/portal-container'
import { BotAvatar } from './BotAvatar'

export type BotEditorTarget = { mode: 'create' } | { mode: 'edit'; bot: BotRecord }

/** One registered account the bot may run on, as an App Server accountRef (Claude refs are `claude:<id>`). */
export type BotAccountChoice = { ref: string; label: string; isDefault: boolean }
/** Registered accounts per harness. */
export type BotAccountChoices = { codex: BotAccountChoice[]; claude: BotAccountChoice[] }

/** The agent fields the editor reads; a host passes its richer agent records. */
export type BotEditorAgent = {
  id: AgentHarnessId
  name: string
  availability: string
  /** The CLI's own model list, offered as model suggestions. */
  models?: ReadonlyArray<{ id: string; displayName: string }>
}

/** Radix Select items cannot have an empty value; this stands for "the harness's default account". */
const DEFAULT_ACCOUNT = '__default__'

/** Editor fields a host can hide when it does not support them. */
export type BotEditorField = 'account' | 'capabilities' | 'recruitable' | 'hostMcpServers'

export type BotEditorDialogProps = {
  target: BotEditorTarget | null
  templates: readonly BotTemplate[]
  availableAgents: readonly BotEditorAgent[]
  /** Bots that already exist, so a new bot's random avatar avoids theirs. */
  existingBots?: readonly BotRecord[]
  onClose: () => void
  onSaved?: (bot: BotRecord) => void
  /** Saves a new bot; the host sets who created it. */
  onCreateBot: (input: Omit<CreateBotInput, 'createdBy'>) => Promise<BotRecord>
  onUpdateBot: (botId: string, patch: UpdateBotPatch) => Promise<BotRecord>
  /** Registered Codex and Claude accounts; without it the Account field offers only the default account. */
  loadAccountChoices?: () => Promise<BotAccountChoices>
  /** Fields not to render; their values are left as they are. Default: every field renders. */
  hiddenFields?: readonly BotEditorField[]
  /** A new bot starts on the only ready agent when exactly one is offered. Default: no agent is preselected. */
  preselectSingleAgent?: boolean
  /** Hides the "Start from" row when there are no templates (only Blank). Default: the row always renders. */
  hideEmptyTemplatePicker?: boolean
  /** False when the host has no bot memory; the subtitle then does not mention it. Default: true. */
  hasMemoryFeature?: boolean
}

/** Create a bot (from a template or from scratch) or edit one. */
export function BotEditorDialog({
  target,
  templates,
  availableAgents,
  existingBots = [],
  onClose,
  onSaved,
  onCreateBot,
  onUpdateBot,
  loadAccountChoices,
  hiddenFields = [],
  preselectSingleAgent = false,
  hideEmptyTemplatePicker = false,
  hasMemoryFeature = true,
}: BotEditorDialogProps) {
  const portalContainer = usePortalContainer()
  const shows = (field: BotEditorField) => !hiddenFields.includes(field)
  const readyAgents = useMemo(
    () => availableAgents.filter((agent) => agent.availability === 'detected'),
    [availableAgents]
  )
  const readyIds = useMemo(() => readyAgents.map((agent) => agent.id), [readyAgents])
  const editing = target?.mode === 'edit' ? target.bot : null
  const [form, setForm] = useState<BotFormState>(() => emptyBotForm(''))
  const [capabilityDraft, setCapabilityDraft] = useState('')
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [accounts, setAccounts] = useState<BotAccountChoices>({ codex: [], claude: [] })
  const [hostMcpServers, setHostMcpServers] = useState(true)

  const shuffledAvatar = (): BotAvatarSpec => ({
    palette: randomBotPalette(existingBots.map((bot) => resolveBotAvatar(bot).palette)),
  })

  useEffect(() => {
    if (!target) return
    setForm(
      target.mode === 'edit'
        ? botFormFromRecord(target.bot)
        : // A new bot starts on the first ready agent, so Create works with no input.
          emptyBotForm(readyAgents[0]?.id ?? '', shuffledAvatar())
    )
    setHostMcpServers(target.mode === 'edit' ? target.bot.hostMcpServers !== false : true)
    setCapabilityDraft('')
    setShowErrors(false)
    setSaving(false)
    setError(null)
    if (loadAccountChoices) void loadAccountChoices().then(setAccounts, () => setAccounts({ codex: [], claude: [] }))
    // Reset only when a new target opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target])

  const errors = validateBotForm(form, readyIds, editing?.harness, !editing)
  const update = (patch: Partial<BotFormState>) => setForm((prev) => ({ ...prev, ...patch }))

  // Harness choices: detected agents, plus the bot's current harness if it is not detected.
  const harnessChoices: Array<{ id: AgentHarnessId; name: string; detected: boolean }> = [
    ...readyAgents.map((agent) => ({ id: agent.id, name: agent.name, detected: true })),
  ]
  if (editing && !readyIds.includes(editing.harness)) {
    const known = availableAgents.find((agent) => agent.id === editing.harness)
    harnessChoices.push({ id: editing.harness, name: known?.name ?? editing.harness, detected: false })
  }
  const modelSuggestions =
    availableAgents.find((agent) => agent.id === form.harness)?.models ?? []
  const accountChoices: BotAccountChoice[] | null =
    form.harness === 'codex' ? [...accounts.codex] : form.harness === 'claude' ? [...accounts.claude] : null
  // Keep a saved account selectable even if it is no longer registered.
  if (accountChoices && form.accountRef && !accountChoices.some((choice) => choice.ref === form.accountRef)) {
    accountChoices.push({ ref: form.accountRef, label: `${form.accountRef} (not registered)`, isDefault: false })
  }

  const commitCapabilityDraft = () => {
    if (!capabilityDraft.trim()) return form.capabilities
    const next = addCapabilities(form.capabilities, capabilityDraft)
    update({ capabilities: next })
    setCapabilityDraft('')
    return next
  }

  const save = async () => {
    const capabilities = commitCapabilityDraft()
    const next = { ...form, capabilities }
    const nextErrors = validateBotForm(next, readyIds, editing?.harness, !editing)
    if (hasBotFormErrors(nextErrors)) {
      setShowErrors(true)
      return
    }
    setSaving(true)
    setError(null)
    try {
      let saved: BotRecord
      if (editing) {
        const patch = botFormToPatch(next, editing)
        if (hostMcpServers !== (editing.hostMcpServers !== false)) patch.hostMcpServers = hostMcpServers
        saved = Object.keys(patch).length
          ? await onUpdateBot(editing.botId, patch)
          : editing
      } else {
        saved = await onCreateBot({
          ...botFormToCreateInput(next),
          ...(hostMcpServers ? {} : { hostMcpServers: false }),
        })
      }
      onSaved?.(saved)
      onClose()
    } catch (caught) {
      setError(ipcErrorMessage(caught))
      setSaving(false)
    }
  }

  return (
    <DialogPrimitive.Root
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <DialogPrimitive.Portal container={portalContainer}>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          data-testid="bot-editor-dialog"
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[min(760px,calc(100vh-48px))] w-[min(620px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-card text-card-foreground shadow-2xl outline-none"
        >
          <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-5 pt-5 pb-4">
            <div className="flex min-w-0 items-center gap-3">
              <BotAvatar harness={form.harness} palette={form.avatar.palette} size={40} />
              <div className="min-w-0">
                <DialogPrimitive.Title className="text-sm font-semibold text-foreground">
                  {editing ? `Edit ${editing.name}` : 'New bot'}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="mt-0.5 text-xs text-muted-foreground">
                  {editing
                    ? 'Changes apply to new chats with this bot.'
                    : hasMemoryFeature
                      ? 'A named teammate with its own charter, memory, and default agent.'
                      : 'A named teammate with its own charter and default agent.'}
                </DialogPrimitive.Description>
              </div>
            </div>
            <DialogPrimitive.Close asChild>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Close" disabled={saving}>
                <X className="size-4" />
              </Button>
            </DialogPrimitive.Close>
          </div>

          <form
            className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            {!editing && !(hideEmptyTemplatePicker && templates.length === 0) ? (
              <Field label="Start from">
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Template">
                  {templates.map((template) => (
                    <ChoiceChip
                      key={template.templateId}
                      selected={form.templateId === template.templateId}
                      onClick={() =>
                        setForm((prev) => applyBotTemplate(prev, template))
                      }
                    >
                      <BotAvatar
                        harness={template.suggestedHarness}
                        palette={paletteForBotId(template.templateId)}
                        size={16}
                      />
                      {template.name}
                    </ChoiceChip>
                  ))}
                  <ChoiceChip
                    selected={form.templateId === null}
                    onClick={() =>
                      setForm({
                        ...emptyBotForm(form.harness, shuffledAvatar()),
                      })
                    }
                  >
                    <Sparkles className="size-3.5" aria-hidden="true" />
                    Blank
                  </ChoiceChip>
                </div>
              </Field>
            ) : null}

            <Field label="Name" htmlFor="bot-name" error={showErrors ? errors.name : undefined}>
              <Input
                id="bot-name"
                autoFocus
                value={form.name}
                maxLength={80}
                placeholder={editing ? 'e.g. Reviewer' : 'New bot'}
                onChange={(event) => update({ name: event.target.value })}
              />
            </Field>

            <AvatarPicker
              value={form.avatar}
              harness={form.harness}
              onChange={(avatar) => update({ avatar })}
              onShuffle={() => update({ avatar: shuffledAvatar() })}
            />

            <Field
              label="Charter"
              htmlFor="bot-charter"
              hint={`${form.charter.trim().length.toLocaleString('en-US')} / ${BOT_FORM_CHARTER_MAX.toLocaleString('en-US')}`}
              error={showErrors ? errors.charter : undefined}
            >
              <Textarea
                id="bot-charter"
                rows={5}
                value={form.charter}
                placeholder={CHARTER_PLACEHOLDER}
                className="min-h-28 resize-y text-[13px] leading-relaxed"
                onChange={(event) => update({ charter: event.target.value })}
              />
            </Field>

            <Field
              label="Intro"
              htmlFor="bot-intro"
              hint={`${normalizeIntro(form.intro).length} / ${BOT_FORM_INTRO_MAX}`}
              error={showErrors ? errors.intro : undefined}
            >
              <Input
                id="bot-intro"
                value={form.intro}
                placeholder="Good at… or Useful when…"
                onChange={(event) => update({ intro: event.target.value })}
              />
              <p className="text-[11px] text-muted-foreground">
                One sentence shown beside the bot when you choose who to talk to. The bot keeps it current from its memory.
              </p>
            </Field>

            <Field label="Agent" error={showErrors ? errors.harness : undefined}>
              {harnessChoices.length === 0 ? (
                <p className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                  No agents are installed on this computer yet. Install one from Settings, then come back.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Agent">
                  {harnessChoices.map((agent) => (
                    <ChoiceChip
                      key={agent.id}
                      selected={form.harness === agent.id}
                      onClick={() => {
                        if (form.harness !== agent.id) update({ harness: agent.id, modelRef: '', accountRef: '' })
                      }}
                    >
                      <LocalAgentIcon agentId={agent.id} size={14} />
                      {agent.name}
                      {!agent.detected ? (
                        <span className="text-[10px] text-muted-foreground">(not installed)</span>
                      ) : null}
                    </ChoiceChip>
                  ))}
                </div>
              )}
            </Field>

            {accountChoices && shows('account') ? (
              <Field label="Account" htmlFor="bot-account">
                <Select
                  value={form.accountRef || DEFAULT_ACCOUNT}
                  onValueChange={(value) => update({ accountRef: value === DEFAULT_ACCOUNT ? '' : value })}
                >
                  <SelectTrigger id="bot-account" data-testid="bot-account-select" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_ACCOUNT}>Default account</SelectItem>
                    {accountChoices.map((choice) => (
                      <SelectItem key={choice.ref} value={choice.ref}>
                        {choice.label}
                        {choice.isDefault ? ' (default)' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}

            <Field label="Model" htmlFor="bot-model" hint="Optional">
              <Input
                id="bot-model"
                value={form.modelRef}
                placeholder="Agent default"
                list="bot-model-suggestions"
                onChange={(event) => update({ modelRef: event.target.value })}
              />
              <datalist id="bot-model-suggestions">
                {modelSuggestions.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.displayName}
                  </option>
                ))}
              </datalist>
            </Field>

            {shows('capabilities') ? (
              <Field label="Capabilities" htmlFor="bot-capability" error={showErrors ? errors.capabilities : undefined}>
                <div className="flex min-h-8 flex-wrap items-center gap-1.5 rounded-md border border-input bg-field px-2 py-1 focus-within:ring-2 focus-within:ring-ring/40">
                  {form.capabilities.map((cap) => (
                    <span
                      key={cap}
                      className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground"
                    >
                      {cap}
                      <button
                        type="button"
                        aria-label={`Remove ${cap}`}
                        className="cursor-pointer rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                        onClick={() => update({ capabilities: form.capabilities.filter((c) => c !== cap) })}
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    id="bot-capability"
                    value={capabilityDraft}
                    placeholder={form.capabilities.length ? 'Add…' : 'e.g. code-review, testing'}
                    className="h-6 min-w-24 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/70"
                    onChange={(event) => setCapabilityDraft(event.target.value)}
                    onBlur={() => commitCapabilityDraft()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ',') {
                        event.preventDefault()
                        commitCapabilityDraft()
                      } else if (event.key === 'Backspace' && !capabilityDraft && form.capabilities.length) {
                        update({ capabilities: form.capabilities.slice(0, -1) })
                      }
                    }}
                  />
                </div>
              </Field>
            ) : null}

            {shows('recruitable') ? (
              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-border-subtle bg-inset px-3.5 py-3">
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-foreground">
                    Allow other bots to recruit this bot
                  </span>
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">
                    A lead bot can bring it onto a team and delegate tasks to it.
                  </span>
                </span>
                <Switch
                  checked={form.recruitable}
                  onCheckedChange={(checked) => update({ recruitable: checked })}
                  aria-label="Allow other bots to recruit this bot"
                />
              </label>
            ) : null}

            {shows('hostMcpServers') ? (
              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-border-subtle bg-inset px-3.5 py-3">
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-foreground">Use your connectors</span>
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">
                    This bot gets the connectors you turned on for its agent.
                  </span>
                </span>
                <Switch
                  checked={hostMcpServers}
                  onCheckedChange={setHostMcpServers}
                  aria-label="Use your connectors"
                />
              </label>
            ) : null}

            {error ? (
              <p role="alert" className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            ) : null}
            <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
          </form>

          <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-5 py-3.5">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              data-testid="bot-editor-save"
              disabled={saving || harnessChoices.length === 0}
              onClick={() => void save()}
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
              {editing ? 'Save changes' : 'Create bot'}
            </Button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function AvatarPicker({
  value,
  harness,
  onChange,
  onShuffle,
}: {
  value: BotAvatarSpec
  harness: string
  onChange: (avatar: BotAvatarSpec) => void
  onShuffle: () => void
}) {
  return (
    <div className="space-y-1.5" data-testid="bot-avatar-picker">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">Avatar</span>
        <Button type="button" variant="ghost" size="xs" onClick={onShuffle} className="h-6 gap-1 text-[11px]">
          <Shuffle className="size-3" aria-hidden="true" /> Shuffle
        </Button>
      </div>
      <div className="flex items-center gap-4 rounded-lg border border-border-subtle bg-inset p-3" data-av-host>
        <BotAvatar harness={harness} palette={value.palette} size={64} />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2" role="radiogroup" aria-label="Palette">
          {BOT_AVATAR_PALETTE_IDS.map((palette: BotAvatarPalette) => {
            const [hi, lo] = BOT_AVATAR_PALETTES[palette]
            return (
              <button
                key={palette}
                type="button"
                role="radio"
                aria-checked={value.palette === palette}
                aria-label={`Palette ${palette}`}
                onClick={() => onChange({ palette })}
                className={cn(
                  'size-6 cursor-pointer rounded-[30%] outline-none ring-offset-2 ring-offset-card transition-shadow focus-visible:ring-2 focus-visible:ring-ring',
                  value.palette === palette && 'ring-2 ring-foreground/70'
                )}
                style={{ background: `linear-gradient(135deg, ${hi}, ${lo})` }}
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}

function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string
  htmlFor?: string
  hint?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={htmlFor} className="text-[11px] font-medium text-muted-foreground">
          {label}
        </label>
        {hint ? <span className="text-[10.5px] text-muted-foreground/75 tabular-nums">{hint}</span> : null}
      </div>
      {children}
      {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
    </div>
  )
}

function ChoiceChip({
  selected,
  onClick,
  children,
}: {
  selected: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={cn(
        'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        selected
          ? 'border-primary bg-coral-soft text-foreground'
          : 'border-border-subtle bg-inset text-muted-foreground hover:border-border hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}
