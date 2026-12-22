import * as React from "react"
import { usePortalContainer } from "./portal-container"
import { cn } from "../../lib/utils"
import { Tooltip as TooltipPrimitive } from "radix-ui"

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  const portalContainer = usePortalContainer()
  return (
    <TooltipPrimitive.Portal container={portalContainer}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "ucu-root ucu:z-50 ucu:w-fit ucu:origin-(--radix-tooltip-content-transform-origin) ucu:animate-in ucu:rounded-md ucu:bg-foreground ucu:px-3 ucu:py-1.5 ucu:text-xs ucu:text-balance ucu:text-background ucu:fade-in-0 ucu:zoom-in-95 ucu:data-[side=bottom]:slide-in-from-top-2 ucu:data-[side=left]:slide-in-from-right-2 ucu:data-[side=right]:slide-in-from-left-2 ucu:data-[side=top]:slide-in-from-bottom-2 ucu:data-[state=closed]:animate-out ucu:data-[state=closed]:fade-out-0 ucu:data-[state=closed]:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="ucu:z-50 ucu:size-2.5 ucu:translate-y-[calc(-50%_-_2px)] ucu:rotate-45 ucu:rounded-[2px] ucu:bg-foreground ucu:fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
