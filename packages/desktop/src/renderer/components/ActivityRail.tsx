import {
  Bot,
  Search,
  Settings,
  UserRound,
  Users,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export type DesktopSection =
  | 'agent'
  | 'bots'
  | 'orchestration'
  | 'search'
  | 'settings'
  | 'account'
  | 'archived'
  | 'schedules'
  /** A team's group chat (the selected team id lives in DesktopApp). */
  | 'group'

const PRIMARY_ITEMS: ReadonlyArray<{
  id: DesktopSection
  label: string
  icon: LucideIcon
}> = [
  { id: 'agent', label: 'Agent chat', icon: Bot },
  { id: 'bots', label: 'Bots', icon: Users },
  { id: 'orchestration', label: 'Project & agent Canvas', icon: Workflow },
  { id: 'search', label: 'Search', icon: Search },
]

export function ActivityRail({
  section,
  loginEnabled,
  onSelect,
}: {
  section: DesktopSection
  loginEnabled: boolean
  onSelect: (section: DesktopSection) => void
}) {
  return (
    <nav
      className="col-start-1 flex min-h-0 flex-col items-center border-r bg-chrome pt-0.5 pb-2.5"
      aria-label="Desktop sections"
    >
      <div className="grid w-full gap-1">
        {PRIMARY_ITEMS.map(({ id, label, icon }) => (
          <RailItem
            key={id}
            label={label}
            icon={icon}
            active={section === id}
            onClick={() => onSelect(id)}
          />
        ))}
      </div>
      <div className="mt-auto grid w-full gap-1">
        <RailItem
          label="Settings"
          icon={Settings}
          active={section === 'settings'}
          onClick={() => onSelect('settings')}
        />
        {loginEnabled ? (
          <RailItem
            label="Account"
            icon={UserRound}
            active={section === 'account'}
            onClick={() => onSelect('account')}
          />
        ) : null}
      </div>
    </nav>
  )
}

function RailItem({
  label,
  icon: Icon,
  active,
  onClick,
}: {
  label: string
  icon: LucideIcon
  active: boolean
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-active={active}
          aria-label={label}
          aria-current={active ? 'page' : undefined}
          onClick={onClick}
          className={cn(
            'relative grid h-10 w-full cursor-pointer place-items-center text-ink-icon transition-colors outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
            'before:absolute before:top-2 before:bottom-2 before:left-0 before:w-0.5 before:rounded-r before:bg-transparent before:transition-colors',
            active && 'text-foreground before:bg-primary'
          )}
        >
          <Icon size={19} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
