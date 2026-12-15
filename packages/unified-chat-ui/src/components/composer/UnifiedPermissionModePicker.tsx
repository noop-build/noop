import { memo } from 'react'
import {
  ChevronDown,
  FilePenLine,
  Hand,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../ui/tooltip'
import {
  AGENT_CHAT_PERMISSION_MODES,
  isAgentChatPermissionMode,
  permissionModeDescription,
  permissionModeLabel,
  type AgentChatPermissionMode,
} from '../../composer-model'
import { cn } from '../../lib/utils'

export const PERMISSION_MODE_ICONS: Record<AgentChatPermissionMode, LucideIcon> =
  {
    ask: Hand,
    'accept-edits': FilePenLine,
    auto: ShieldCheck,
    'full-access': ShieldAlert,
  }

export function UnifiedPermissionModeName({
  mode,
  truncate = false,
}: {
  mode: AgentChatPermissionMode
  truncate?: boolean
}) {
  const Icon = PERMISSION_MODE_ICONS[mode]
  const label = permissionModeLabel(mode)
  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-1.5',
        mode === 'full-access' && 'text-warning'
      )}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span
        data-composer-label={truncate ? '' : undefined}
        className={cn(truncate && 'truncate')}
      >
        {label}
      </span>
    </span>
  )
}

export type UnifiedPermissionModePickerProps = {
  current: AgentChatPermissionMode | string | undefined
  modes?: readonly AgentChatPermissionMode[]
  agentId?: string | null
  disabled?: boolean
  onSelect: (mode: AgentChatPermissionMode) => void
}

export const UnifiedPermissionModePicker = memo(
  function UnifiedPermissionModePicker({
    current = 'ask',
    modes = AGENT_CHAT_PERMISSION_MODES,
    agentId,
    disabled = false,
    onSelect,
  }: UnifiedPermissionModePickerProps) {
    const label = isAgentChatPermissionMode(current)
      ? permissionModeLabel(current)
      : 'Permissions'

    return (
      <TooltipProvider>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild disabled={disabled}>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid="composer-permission-trigger"
                  data-permission-mode={current}
                  aria-label={`Permissions ${label}`}
                  className="max-w-44 min-w-0 shrink gap-1 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
                >
                  {isAgentChatPermissionMode(current) ? (
                    <UnifiedPermissionModeName mode={current} truncate />
                  ) : (
                    <>
                      <Settings2 className="size-3.5 shrink-0" aria-hidden="true" />
                      <span data-composer-label="" className="truncate">
                        {label}
                      </span>
                    </>
                  )}
                  <ChevronDown
                    data-composer-label=""
                    className="size-3 shrink-0 opacity-70"
                    aria-hidden="true"
                  />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              Permissions
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            align="start"
            side="top"
            collisionPadding={8}
            className="w-72"
            data-testid="composer-permission-menu"
          >
            <DropdownMenuRadioGroup
              aria-label="Permissions"
              value={isAgentChatPermissionMode(current) ? current : 'ask'}
            >
              {modes.map((mode) => (
                <DropdownMenuRadioItem
                  key={mode}
                  value={mode}
                  disabled={disabled}
                  data-testid={`composer-permission-option-${mode}`}
                  onSelect={() => onSelect(mode)}
                >
                  <div className="min-w-0 py-0.5">
                    <UnifiedPermissionModeName mode={mode} />
                    <div className="mt-0.5 text-[11px] leading-snug font-normal text-muted-foreground">
                      {permissionModeDescription(mode, agentId)}
                    </div>
                  </div>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
    )
  }
)
