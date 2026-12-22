import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "../../lib/utils"

const alertVariants = cva(
  "ucu:relative ucu:grid ucu:w-full ucu:grid-cols-[0_1fr] ucu:items-start ucu:gap-y-0.5 ucu:rounded-lg ucu:border ucu:px-3.5 ucu:py-2.5 ucu:text-xs ucu:has-[>svg]:grid-cols-[16px_1fr] ucu:has-[>svg]:gap-x-2.5 ucu:[&>svg]:size-4 ucu:[&>svg]:translate-y-0.5 ucu:[&>svg]:text-current",
  {
    variants: {
      variant: {
        default: "ucu:bg-card ucu:text-card-foreground",
        destructive:
          "ucu:border-danger-border ucu:bg-danger-soft ucu:text-destructive-foreground ucu:[&>svg]:text-destructive",
        warning:
          "ucu:border-warning-border ucu:bg-warning-soft ucu:text-foreground ucu:[&>svg]:text-warning",
        coral:
          "ucu:border-coral-border ucu:bg-coral-soft ucu:text-foreground ucu:[&>svg]:text-primary",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn("ucu:col-start-2 ucu:line-clamp-1 ucu:min-h-4 ucu:font-semibold ucu:tracking-tight", className)}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "ucu:col-start-2 ucu:grid ucu:justify-items-start ucu:gap-1 ucu:text-xs ucu:leading-relaxed ucu:text-ink-secondary ucu:[&_p]:leading-relaxed",
        className
      )}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription }
