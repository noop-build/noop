import { PencilRuler, Target, X, type LucideIcon } from 'lucide-react'
import { Button } from '../ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../ui/tooltip'

export function UnifiedComposerModeChip({
  icon: Icon,
  label,
  exitLabel,
  testId,
  disabled = false,
  onExit,
}: {
  icon: LucideIcon
  label: string
  exitLabel: string
  testId?: string
  disabled?: boolean
  onExit: () => void
}) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid={testId}
            aria-label={exitLabel}
            disabled={disabled}
            onClick={onExit}
            className="ucu:group/mode-chip ucu:gap-1 ucu:px-2 ucu:text-xs"
          >
            <Icon
              aria-hidden="true"
              className="ucu:size-3.5 ucu:shrink-0 ucu:group-hover/mode-chip:hidden ucu:group-focus-visible/mode-chip:hidden"
            />
            <X
              aria-hidden="true"
              className="ucu:hidden ucu:size-3.5 ucu:shrink-0 ucu:group-hover/mode-chip:block ucu:group-focus-visible/mode-chip:block"
            />
            <span data-composer-label="">{label}</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {exitLabel}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export function UnifiedComposerPlanChip({
  disabled,
  onExit,
}: {
  disabled?: boolean
  onExit: () => void
}) {
  return (
    <UnifiedComposerModeChip
      icon={PencilRuler}
      label="Plan"
      exitLabel="Exit plan mode"
      testId="composer-plan-chip"
      disabled={disabled}
      onExit={onExit}
    />
  )
}

export function UnifiedComposerGoalChip({
  disabled,
  onExit,
}: {
  disabled?: boolean
  onExit: () => void
}) {
  return (
    <UnifiedComposerModeChip
      icon={Target}
      label="Goal"
      exitLabel="Exit goal mode"
      testId="composer-goal-chip"
      disabled={disabled}
      onExit={onExit}
    />
  )
}
