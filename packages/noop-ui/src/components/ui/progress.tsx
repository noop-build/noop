import * as React from "react"
import { Progress as ProgressPrimitive } from "radix-ui"
import { cn } from "../../lib/utils"

function Progress({
  className,
  value,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  const clamped = Math.max(0, Math.min(100, value ?? 0))
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      className={cn(
        "ucu:relative ucu:h-1.5 ucu:w-full ucu:overflow-hidden ucu:rounded-full ucu:bg-secondary",
        className
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="ucu:h-full ucu:w-full ucu:flex-1 ucu:bg-primary ucu:transition-transform"
        style={{ transform: `translateX(-${100 - clamped}%)` }}
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }
