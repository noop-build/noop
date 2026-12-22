import * as React from "react"
import { usePortalContainer } from "./portal-container"
import { HoverCard as HoverCardPrimitive } from "radix-ui"
import { cn } from "../../lib/utils"

function HoverCard({
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Root>) {
  return <HoverCardPrimitive.Root data-slot="hover-card" {...props} />
}

function HoverCardTrigger({
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Trigger>) {
  return (
    <HoverCardPrimitive.Trigger data-slot="hover-card-trigger" {...props} />
  )
}

function HoverCardContent({
  className,
  align = "end",
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Content>) {
  const portalContainer = usePortalContainer()
  return (
    <HoverCardPrimitive.Portal container={portalContainer} data-slot="hover-card-portal">
      <HoverCardPrimitive.Content
        data-slot="hover-card-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "ucu-root ucu:z-50 ucu:w-72 ucu:origin-(--radix-hover-card-content-transform-origin) ucu:rounded-lg ucu:border ucu:bg-popover ucu:p-3.5 ucu:text-popover-foreground ucu:shadow-xl ucu:outline-hidden ucu:data-[side=bottom]:slide-in-from-top-2 ucu:data-[side=left]:slide-in-from-right-2 ucu:data-[side=right]:slide-in-from-left-2 ucu:data-[side=top]:slide-in-from-bottom-2 ucu:data-[state=closed]:animate-out ucu:data-[state=closed]:fade-out-0 ucu:data-[state=closed]:zoom-out-95 ucu:data-[state=open]:animate-in ucu:data-[state=open]:fade-in-0 ucu:data-[state=open]:zoom-in-95",
          className
        )}
        {...props}
      />
    </HoverCardPrimitive.Portal>
  )
}

export { HoverCard, HoverCardTrigger, HoverCardContent }
