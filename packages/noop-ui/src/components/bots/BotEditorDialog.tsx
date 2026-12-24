import { Loader2, Shuffle, Sparkles, X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { BotRecord, CreateBotInput, UpdateBotPatch } from '@noop-build/agent-runtime-contracts'
import { Button } from '../ui/button'
import { ColorPicker } from '../ui/color-picker'
import { Input } from '../ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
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
  type BotTemplateView,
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
  botAvatarColors,
  isBotAvatarPalette,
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
  templates: readonly BotTemplateView[]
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
        <DialogPrimitive.Overlay className="ucu:fixed ucu:inset-0 ucu:z-50 ucu:bg-black/55 ucu:backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          data-testid="bot-editor-dialog"
          className="ucu:fixed ucu:top-1/2 ucu:left-1/2 ucu:z-50 ucu:flex ucu:max-h-[min(760px,calc(100vh-48px))] ucu:w-[min(620px,calc(100vw-32px))] ucu:-translate-x-1/2 ucu:-translate-y-1/2 ucu:flex-col ucu:rounded-xl ucu:border ucu:border-border ucu:bg-card ucu:text-card-foreground ucu:shadow-2xl ucu:outline-none"
        >
          <div className="ucu:flex ucu:items-start ucu:justify-between ucu:gap-3 ucu:border-b ucu:border-border-subtle ucu:px-5 ucu:pt-5 ucu:pb-4">
            <div className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-3">
              <BotAvatar harness={form.harness} palette={form.avatar.palette} size={40} />
              <div className="ucu:min-w-0">
                <DialogPrimitive.Title className="ucu:text-sm ucu:font-semibold ucu:text-foreground">
                  {editing ? `Edit ${editing.name}` : 'New bot'}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="ucu:mt-0.5 ucu:text-xs ucu:text-muted-foreground">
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
                <X className="ucu:size-4" />
              </Button>
            </DialogPrimitive.Close>
          </div>

          <form
            className="ucu:min-h-0 ucu:flex-1 ucu:space-y-4 ucu:overflow-y-auto ucu:px-5 ucu:py-4"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            {!editing && !(hideEmptyTemplatePicker && templates.length === 0) ? (
              <Field label="Start from">
                <div className="ucu:flex ucu:flex-wrap ucu:gap-1.5" role="radiogroup" aria-label="Template">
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
                    <Sparkles className="ucu:size-3.5" aria-hidden="true" />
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
                className="ucu:min-h-28 ucu:resize-y ucu:text-[13px] ucu:leading-relaxed"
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
              <p className="ucu:text-[11px] ucu:text-muted-foreground">
                One sentence shown beside the bot when you choose who to talk to. The bot keeps it current from its memory.
              </p>
            </Field>

            <Field label="Agent" error={showErrors ? errors.harness : undefined}>
              {harnessChoices.length === 0 ? (
                <p className="ucu:rounded-md ucu:border ucu:border-dashed ucu:border-border ucu:px-3 ucu:py-2 ucu:text-xs ucu:text-muted-foreground">
                  No agents are installed on this computer yet. Install one from Settings, then come back.
                </p>
              ) : (
                <div className="ucu:flex ucu:flex-wrap ucu:gap-1.5" role="radiogroup" aria-label="Agent">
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
                        <span className="ucu:text-[10px] ucu:text-muted-foreground">(not installed)</span>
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
                  <SelectTrigger id="bot-account" data-testid="bot-account-select" className="ucu:w-full">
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
                <div className="ucu:flex ucu:min-h-8 ucu:flex-wrap ucu:items-center ucu:gap-1.5 ucu:rounded-md ucu:border ucu:border-input ucu:bg-field ucu:px-2 ucu:py-1 ucu:focus-within:ring-2 ucu:focus-within:ring-ring/40">
                  {form.capabilities.map((cap) => (
                    <span
                      key={cap}
                      className="ucu:inline-flex ucu:items-center ucu:gap-1 ucu:rounded-full ucu:bg-secondary ucu:px-2 ucu:py-0.5 ucu:text-[11px] ucu:font-medium ucu:text-secondary-foreground"
                    >
                      {cap}
                      <button
                        type="button"
                        aria-label={`Remove ${cap}`}
                        className="ucu:cursor-pointer ucu:rounded-full ucu:text-muted-foreground ucu:outline-none ucu:hover:text-foreground ucu:focus-visible:ring-1 ucu:focus-visible:ring-ring"
                        onClick={() => update({ capabilities: form.capabilities.filter((c) => c !== cap) })}
                      >
                        <X className="ucu:size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    id="bot-capability"
                    value={capabilityDraft}
                    placeholder={form.capabilities.length ? 'Add…' : 'e.g. code-review, testing'}
                    className="ucu:h-6 ucu:min-w-24 ucu:flex-1 ucu:bg-transparent ucu:text-xs ucu:outline-none ucu:placeholder:text-muted-foreground/70"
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
              <label className="ucu:flex ucu:cursor-pointer ucu:items-start ucu:justify-between ucu:gap-4 ucu:rounded-lg ucu:border ucu:border-border-subtle ucu:bg-inset ucu:px-3.5 ucu:py-3">
                <span className="ucu:min-w-0">
                  <span className="ucu:block ucu:text-xs ucu:font-medium ucu:text-foreground">
                    Allow other bots to recruit this bot
                  </span>
                  <span className="ucu:mt-0.5 ucu:block ucu:text-[11px] ucu:text-muted-foreground">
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
              <label className="ucu:flex ucu:cursor-pointer ucu:items-start ucu:justify-between ucu:gap-4 ucu:rounded-lg ucu:border ucu:border-border-subtle ucu:bg-inset ucu:px-3.5 ucu:py-3">
                <span className="ucu:min-w-0">
                  <span className="ucu:block ucu:text-xs ucu:font-medium ucu:text-foreground">Use your connectors</span>
                  <span className="ucu:mt-0.5 ucu:block ucu:text-[11px] ucu:text-muted-foreground">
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
              <p role="alert" className="ucu:rounded-md ucu:border ucu:border-danger-border ucu:bg-danger-soft ucu:px-3 ucu:py-2 ucu:text-xs ucu:text-destructive">
                {error}
              </p>
            ) : null}
            <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
          </form>

          <div className="ucu:flex ucu:items-center ucu:justify-end ucu:gap-2 ucu:border-t ucu:border-border-subtle ucu:px-5 ucu:py-3.5">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              data-testid="bot-editor-save"
              disabled={saving || harnessChoices.length === 0}
              onClick={() => void save()}
            >
              {saving ? <Loader2 className="ucu:size-3.5 ucu:animate-spin" aria-hidden="true" /> : null}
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
    <div className="ucu:space-y-1.5" data-testid="bot-avatar-picker">
      <div className="ucu:flex ucu:items-baseline ucu:justify-between ucu:gap-2">
        <span className="ucu:text-[11px] ucu:font-medium ucu:text-muted-foreground">Avatar</span>
        <Button type="button" variant="ghost" size="xs" onClick={onShuffle} className="ucu:h-6 ucu:gap-1 ucu:text-[11px]">
          <Shuffle className="ucu:size-3" aria-hidden="true" /> Shuffle
        </Button>
      </div>
      <div className="ucu:flex ucu:items-center ucu:gap-4 ucu:rounded-lg ucu:border ucu:border-border-subtle ucu:bg-inset ucu:p-3" data-av-host>
        <BotAvatar harness={harness} palette={value.palette} size={64} />
        <div className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:flex-wrap ucu:items-center ucu:gap-2" role="radiogroup" aria-label="Palette">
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
                className={cn(SWATCH_CLASS, value.palette === palette && 'ucu:ring-2 ucu:ring-foreground/70')}
                style={{ background: `linear-gradient(135deg, ${hi}, ${lo})` }}
              />
            )
          })}
          <CustomColorSwatch value={value} onChange={onChange} />
        </div>
      </div>
    </div>
  )
}

const SWATCH_CLASS =
  'ucu:size-6 ucu:cursor-pointer ucu:rounded-[30%] ucu:outline-none ucu:ring-offset-2 ucu:ring-offset-card ucu:transition-shadow ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring'

/**
 * The 9th swatch: opens a color picker that starts at the avatar's dark stop. Opening it changes
 * nothing; the first drag or valid hex makes the avatar a custom color.
 */
function CustomColorSwatch({
  value,
  onChange,
}: {
  value: BotAvatarSpec
  onChange: (avatar: BotAvatarSpec) => void
}) {
  const custom = !isBotAvatarPalette(value.palette)
  const [hi, lo] = botAvatarColors(value.palette).stops
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="radio"
          aria-checked={custom}
          aria-label="Custom color"
          className={cn(SWATCH_CLASS, custom && 'ucu:ring-2 ucu:ring-foreground/70')}
          style={{
            background: custom
              ? `linear-gradient(135deg, ${hi}, ${lo})`
              : 'conic-gradient(from 180deg, #f04e37, #e8a40c, #6baa18, #139c78, #1786d9, #7a3fe6, #c23fa8, #f04e37)',
          }}
        />
      </PopoverTrigger>
      <PopoverContent align="end" className="ucu:w-auto ucu:p-3" data-testid="bot-avatar-color-picker">
        <ColorPicker value={lo} onChange={(hex) => onChange({ palette: hex as `#${string}` })} />
      </PopoverContent>
    </Popover>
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
    <div className="ucu:space-y-1.5">
      <div className="ucu:flex ucu:items-baseline ucu:justify-between ucu:gap-2">
        <label htmlFor={htmlFor} className="ucu:text-[11px] ucu:font-medium ucu:text-muted-foreground">
          {label}
        </label>
        {hint ? <span className="ucu:text-[10.5px] ucu:text-muted-foreground/75 ucu:tabular-nums">{hint}</span> : null}
      </div>
      {children}
      {error ? <p className="ucu:text-[11px] ucu:text-destructive">{error}</p> : null}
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
        'ucu:inline-flex ucu:cursor-pointer ucu:items-center ucu:gap-1.5 ucu:rounded-md ucu:border ucu:px-2.5 ucu:py-1.5 ucu:text-xs ucu:font-medium ucu:transition-colors ucu:outline-none ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring/50',
        selected
          ? 'ucu:border-primary ucu:bg-coral-soft ucu:text-foreground'
          : 'ucu:border-border-subtle ucu:bg-inset ucu:text-muted-foreground ucu:hover:border-border ucu:hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}
