import * as React from "react"
import { cn } from "../../lib/utils"

function Card({
  className,
  as: Comp = "div",
  ...props
}: React.ComponentProps<"div"> & {
  as?: "div" | "section" | "article"
}) {
  return (
    <Comp
      data-slot="card"
      className={cn(
        "flex flex-col gap-4 rounded-lg border bg-card p-4 text-card-foreground shadow-2xs",
        className
      )}
      {...props}
    />
  )
}

export { Card }
