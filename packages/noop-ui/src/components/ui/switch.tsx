import * as React from "react"
import { Switch as SwitchPrimitive } from "radix-ui"
import { cn } from "../../lib/utils"

function Switch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "ucu:peer ucu:inline-flex ucu:h-5 ucu:w-9 ucu:shrink-0 ucu:cursor-pointer ucu:items-center ucu:rounded-full ucu:border ucu:border-transparent ucu:shadow-2xs ucu:transition-colors ucu:outline-none ucu:focus-visible:border-ring ucu:focus-visible:ring-[3px] ucu:focus-visible:ring-ring/40 ucu:disabled:cursor-not-allowed ucu:disabled:opacity-50 ucu:data-[state=checked]:bg-primary ucu:data-[state=unchecked]:bg-faint/55",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "ucu:pointer-events-none ucu:block ucu:size-4 ucu:rounded-full ucu:bg-white ucu:shadow-xs ucu:ring-0 ucu:transition-transform ucu:data-[state=checked]:translate-x-4 ucu:data-[state=unchecked]:translate-x-0"
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
