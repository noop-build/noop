import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { cn } from '../lib/utils'

// Borderless select used in toolbars and the sidebar, where a full form field
// would be too heavy.
export function CompactSelect({
  value,
  options,
  onChange,
  label,
  placeholder,
  disabled,
  testId,
  className,
}: {
  value: string | null
  options: Array<{ value: string; label: string; disabled?: boolean }>
  onChange: (value: string) => void
  label: string
  placeholder?: string
  disabled?: boolean
  testId?: string
  className?: string
}) {
  return (
    <Select value={value ?? undefined} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        size="sm"
        aria-label={label}
        data-testid={testId}
        className={cn(
          'h-7 max-w-64 gap-1 border-0 bg-transparent px-2 text-xs shadow-none hover:bg-accent dark:bg-transparent dark:hover:bg-accent',
          className
        )}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            disabled={option.disabled}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
