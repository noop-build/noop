"use client"

import * as React from "react"
import { cn } from "../../lib/utils"
import { Separator as SeparatorPrimitive } from "radix-ui"

function Separator({
  className,
  orientation = "horizontal",
  decorative = true,
  ...props
}: React.ComponentProps<typeof SeparatorPrimitive.Root>) {
  return (
    <SeparatorPrimitive.Root
      data-slot="separator"
      decorative={decorative}
      orientation={orientation}
      className={cn(
        "ucu:shrink-0 ucu:bg-border ucu:data-[orientation=horizontal]:h-px ucu:data-[orientation=horizontal]:w-full ucu:data-[orientation=vertical]:h-full ucu:data-[orientation=vertical]:w-px",
        className
      )}
      {...props}
    />
  )
}

export { Separator }
