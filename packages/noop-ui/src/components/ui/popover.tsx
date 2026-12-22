import * as React from "react"
import { usePortalContainer } from "./portal-container"
import { Popover as PopoverPrimitive } from "radix-ui"
import { cn } from "../../lib/utils"

function Popover({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = "center",
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  const portalContainer = usePortalContainer()
  return (
    <PopoverPrimitive.Portal container={portalContainer}>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "ucu-root ucu:z-50 ucu:w-72 ucu:origin-(--radix-popover-content-transform-origin) ucu:rounded-lg ucu:border ucu:bg-popover ucu:p-2 ucu:text-popover-foreground ucu:shadow-popover ucu:outline-hidden ucu:data-[side=bottom]:slide-in-from-top-2 ucu:data-[side=left]:slide-in-from-right-2 ucu:data-[side=right]:slide-in-from-left-2 ucu:data-[side=top]:slide-in-from-bottom-2 ucu:data-[state=closed]:animate-out ucu:data-[state=closed]:fade-out-0 ucu:data-[state=closed]:zoom-out-95 ucu:data-[state=open]:animate-in ucu:data-[state=open]:fade-in-0 ucu:data-[state=open]:zoom-in-95",
          className
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverTrigger, PopoverContent }
