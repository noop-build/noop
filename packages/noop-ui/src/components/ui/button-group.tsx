import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "../../lib/utils"
import { Slot } from "radix-ui"

import { Separator } from "./separator"

const buttonGroupVariants = cva(
  "ucu:flex ucu:w-fit ucu:items-stretch ucu:has-[>[data-slot=button-group]]:gap-2 ucu:[&>*]:focus-visible:relative ucu:[&>*]:focus-visible:z-10 ucu:has-[select[aria-hidden=true]:last-child]:[&>[data-slot=select-trigger]:last-of-type]:rounded-r-md ucu:[&>[data-slot=select-trigger]:not([class*='w-'])]:w-fit ucu:[&>input]:flex-1",
  {
    variants: {
      orientation: {
        horizontal:
          "ucu:[&>*:not(:first-child)]:rounded-l-none ucu:[&>*:not(:first-child)]:border-l-0 ucu:[&>*:not(:last-child)]:rounded-r-none",
        vertical:
          "ucu:flex-col ucu:[&>*:not(:first-child)]:rounded-t-none ucu:[&>*:not(:first-child)]:border-t-0 ucu:[&>*:not(:last-child)]:rounded-b-none",
      },
    },
    defaultVariants: {
      orientation: "horizontal",
    },
  }
)

function ButtonGroup({
  className,
  orientation,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof buttonGroupVariants>) {
  return (
    <div
      role="group"
      data-slot="button-group"
      data-orientation={orientation}
      className={cn(buttonGroupVariants({ orientation }), className)}
      {...props}
    />
  )
}

function ButtonGroupText({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"div"> & {
  asChild?: boolean
}) {
  const Comp = asChild ? Slot.Root : "div"

  return (
    <Comp
      className={cn(
        "ucu:flex ucu:items-center ucu:gap-2 ucu:rounded-md ucu:border ucu:bg-muted ucu:px-4 ucu:text-sm ucu:font-medium ucu:shadow-xs ucu:[&_svg]:pointer-events-none ucu:[&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    />
  )
}

function ButtonGroupSeparator({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="button-group-separator"
      orientation={orientation}
      className={cn(
        "ucu:relative ucu:m-0! ucu:self-stretch ucu:bg-input ucu:data-[orientation=vertical]:h-auto",
        className
      )}
      {...props}
    />
  )
}

export {
  ButtonGroup,
  ButtonGroupSeparator,
  ButtonGroupText,
  buttonGroupVariants,
}
