import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "../../lib/utils"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "ucu:inline-flex ucu:shrink-0 ucu:cursor-pointer ucu:items-center ucu:justify-center ucu:gap-1.5 ucu:rounded-md ucu:text-xs ucu:font-medium ucu:whitespace-nowrap ucu:transition-colors ucu:outline-none ucu:select-none ucu:focus-visible:border-ring ucu:focus-visible:ring-[3px] ucu:focus-visible:ring-ring/40 ucu:active:translate-y-px ucu:disabled:pointer-events-none ucu:disabled:cursor-not-allowed ucu:disabled:opacity-50 ucu:aria-invalid:border-destructive ucu:aria-invalid:ring-destructive/20 ucu:[&_svg]:pointer-events-none ucu:[&_svg]:shrink-0 ucu:[&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        default: "ucu:bg-primary ucu:text-primary-foreground ucu:shadow-2xs ucu:hover:bg-primary/90",
        destructive:
          "ucu:bg-destructive ucu:text-white ucu:shadow-2xs ucu:hover:bg-destructive/90 ucu:focus-visible:ring-destructive/30",
        outline:
          "ucu:border ucu:border-input ucu:bg-card ucu:text-ink-secondary ucu:shadow-2xs ucu:hover:border-faint ucu:hover:bg-accent ucu:hover:text-foreground",
        secondary:
          "ucu:border ucu:border-border-subtle ucu:bg-secondary ucu:text-secondary-foreground ucu:hover:bg-secondary/80",
        ghost:
          "ucu:text-muted-foreground ucu:hover:bg-accent ucu:hover:text-foreground",
        link: "ucu:text-primary ucu:underline-offset-4 ucu:hover:underline",
      },
      size: {
        default: "ucu:h-8 ucu:px-3 ucu:py-1.5",
        xs: "ucu:h-6 ucu:gap-1 ucu:rounded-sm ucu:px-2 ucu:text-(length:--chat-text-xs) ucu:[&_svg:not([class*='size-'])]:size-3",
        sm: "ucu:h-7 ucu:gap-1.5 ucu:rounded-md ucu:px-2.5 ucu:text-xs",
        lg: "ucu:h-9 ucu:rounded-md ucu:px-4 ucu:text-sm",
        icon: "ucu:size-8",
        "icon-xs": "ucu:size-6 ucu:rounded-sm ucu:[&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "ucu:size-7 ucu:rounded-md",
        "icon-lg": "ucu:size-9 ucu:rounded-md",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
