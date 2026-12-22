import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "../../lib/utils"
import { Slot } from "radix-ui"

const badgeVariants = cva(
  "ucu:inline-flex ucu:w-fit ucu:shrink-0 ucu:items-center ucu:justify-center ucu:gap-1 ucu:overflow-hidden ucu:rounded-full ucu:border ucu:border-transparent ucu:px-2 ucu:py-0.5 ucu:text-(length:--chat-text-xs) ucu:font-medium ucu:whitespace-nowrap ucu:transition-[color,box-shadow] ucu:focus-visible:border-ring ucu:focus-visible:ring-[3px] ucu:focus-visible:ring-ring/50 ucu:[&>svg]:pointer-events-none ucu:[&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "ucu:bg-primary ucu:text-primary-foreground ucu:[a&]:hover:bg-primary/90",
        secondary:
          "ucu:border-border-subtle ucu:bg-secondary ucu:text-secondary-foreground ucu:[a&]:hover:bg-secondary/90",
        destructive:
          "ucu:border-danger-border ucu:bg-danger-soft ucu:text-destructive ucu:[a&]:hover:bg-destructive/20",
        outline:
          "ucu:border-border ucu:bg-card ucu:text-ink-secondary ucu:[a&]:hover:bg-accent ucu:[a&]:hover:text-accent-foreground",
        success:
          "ucu:border-success-border ucu:bg-success-soft ucu:text-success",
        warning:
          "ucu:border-warning-border ucu:bg-warning-soft ucu:text-warning",
        coral:
          "ucu:border-coral-border ucu:bg-coral-soft ucu:text-coral-strong",
        ghost: "ucu:[a&]:hover:bg-accent ucu:[a&]:hover:text-accent-foreground",
        link: "ucu:text-primary ucu:underline-offset-4 ucu:[a&]:hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
