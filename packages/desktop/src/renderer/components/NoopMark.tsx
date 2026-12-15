import { cn } from '@/lib/utils'
import markUrl from '../assets/noop-mark.png'

export function NoopMark({
  size = 28,
  label,
  className,
}: {
  size?: number
  label?: boolean
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex min-w-0 items-center gap-2 text-sm font-semibold tracking-tight text-foreground select-none',
        className
      )}
    >
      <img
        className="block shrink-0 rounded-[7px] object-contain"
        src={markUrl}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
      />
      {label ? <span className="truncate">Noop</span> : null}
    </span>
  )
}
