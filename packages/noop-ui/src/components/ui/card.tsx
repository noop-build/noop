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
        "ucu:flex ucu:flex-col ucu:gap-4 ucu:rounded-lg ucu:border ucu:bg-card ucu:p-4 ucu:text-card-foreground ucu:shadow-2xs",
        className
      )}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "ucu:@container/card-header ucu:grid ucu:auto-rows-min ucu:grid-rows-[auto_auto] ucu:items-start ucu:gap-1.5 ucu:has-data-[slot=card-action]:grid-cols-[1fr_auto] ucu:[.border-b]:pb-3.5",
        className
      )}
      {...props}
    />
  )
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn("ucu:text-sm ucu:leading-snug ucu:font-semibold ucu:text-foreground", className)}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("ucu:text-xs ucu:leading-relaxed ucu:text-muted-foreground", className)}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "ucu:col-start-2 ucu:row-span-2 ucu:row-start-1 ucu:self-start ucu:justify-self-end",
        className
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("ucu:flex ucu:flex-col ucu:gap-3", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("ucu:flex ucu:items-center ucu:gap-2 ucu:[.border-t]:pt-3.5", className)}
      {...props}
    />
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
