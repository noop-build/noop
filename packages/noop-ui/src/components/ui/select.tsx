import * as React from "react"
import { usePortalContainer } from "./portal-container"
import { cn } from "../../lib/utils"
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react"
import { Select as SelectPrimitive } from "radix-ui"

function Select({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Root>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />
}

function SelectGroup({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />
}

function SelectValue({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  size?: "xs" | "sm" | "default"
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "ucu:flex ucu:w-fit ucu:cursor-pointer ucu:items-center ucu:justify-between ucu:gap-1.5 ucu:rounded-md ucu:border ucu:border-input ucu:bg-field ucu:px-2.5 ucu:py-1.5 ucu:text-xs ucu:whitespace-nowrap ucu:text-foreground ucu:shadow-2xs ucu:transition-[color,box-shadow,border-color] ucu:outline-none ucu:hover:bg-accent/50 ucu:focus-visible:border-ring ucu:focus-visible:ring-[3px] ucu:focus-visible:ring-ring/40 ucu:disabled:pointer-events-none ucu:disabled:cursor-not-allowed ucu:disabled:opacity-50 ucu:aria-invalid:border-destructive ucu:aria-invalid:ring-destructive/20 ucu:data-[placeholder]:text-muted-foreground ucu:data-[size=default]:h-8 ucu:data-[size=sm]:h-7 ucu:data-[size=sm]:px-2 ucu:data-[size=xs]:h-7 ucu:data-[size=xs]:px-2 ucu:data-[size=xs]:text-(length:--chat-text-xs) ucu:*:data-[slot=select-value]:line-clamp-1 ucu:*:data-[slot=select-value]:flex ucu:*:data-[slot=select-value]:items-center ucu:*:data-[slot=select-value]:gap-1.5 ucu:[&_svg]:pointer-events-none ucu:[&_svg]:shrink-0 ucu:[&_svg:not([class*='size-'])]:size-3.5 ucu:[&_svg:not([class*='text-'])]:text-muted-foreground",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon className="ucu:size-3.5 ucu:opacity-60" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  children,
  position = "popper",
  align = "start",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  const portalContainer = usePortalContainer()
  return (
    <SelectPrimitive.Portal container={portalContainer}>
      <SelectPrimitive.Content
        data-slot="select-content"
        className={cn(
          "ucu-root ucu:relative ucu:z-50 ucu:max-h-(--radix-select-content-available-height) ucu:min-w-[8rem] ucu:origin-(--radix-select-content-transform-origin) ucu:overflow-x-hidden ucu:overflow-y-auto ucu:rounded-md ucu:border ucu:bg-popover ucu:text-popover-foreground ucu:shadow-popover ucu:data-[side=bottom]:slide-in-from-top-2 ucu:data-[side=left]:slide-in-from-right-2 ucu:data-[side=right]:slide-in-from-left-2 ucu:data-[side=top]:slide-in-from-bottom-2 ucu:data-[state=closed]:animate-out ucu:data-[state=closed]:fade-out-0 ucu:data-[state=closed]:zoom-out-95 ucu:data-[state=open]:animate-in ucu:data-[state=open]:fade-in-0 ucu:data-[state=open]:zoom-in-95",
          position === "popper" &&
            "ucu:data-[side=bottom]:translate-y-1 ucu:data-[side=left]:-translate-x-1 ucu:data-[side=right]:translate-x-1 ucu:data-[side=top]:-translate-y-1",
          className
        )}
        position={position}
        align={align}
        {...props}
      >
        <SelectScrollUpButton />
        <SelectPrimitive.Viewport
          className={cn(
            "ucu:p-1",
            position === "popper" &&
              "ucu:h-[var(--radix-select-trigger-height)] ucu:w-full ucu:min-w-[var(--radix-select-trigger-width)] ucu:scroll-my-1"
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn("ucu:px-2 ucu:py-1.5 ucu:text-xs ucu:text-muted-foreground", className)}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "ucu:relative ucu:flex ucu:w-full ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-sm ucu:py-1.5 ucu:pr-7 ucu:pl-2 ucu:text-xs ucu:outline-hidden ucu:select-none ucu:focus:bg-accent ucu:focus:text-accent-foreground ucu:data-[disabled]:pointer-events-none ucu:data-[disabled]:opacity-50 ucu:[&_svg]:pointer-events-none ucu:[&_svg]:shrink-0 ucu:[&_svg:not([class*='size-'])]:size-3.5 ucu:[&_svg:not([class*='text-'])]:text-muted-foreground ucu:*:[span]:last:flex ucu:*:[span]:last:items-center ucu:*:[span]:last:gap-2",
        className
      )}
      {...props}
    >
      <span
        data-slot="select-item-indicator"
        className="ucu:absolute ucu:right-2 ucu:flex ucu:size-3.5 ucu:items-center ucu:justify-center"
      >
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="ucu:size-3.5" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  )
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("ucu:pointer-events-none ucu:-mx-1 ucu:my-1 ucu:h-px ucu:bg-border", className)}
      {...props}
    />
  )
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      className={cn(
        "ucu:flex ucu:cursor-default ucu:items-center ucu:justify-center ucu:py-1",
        className
      )}
      {...props}
    >
      <ChevronUpIcon className="ucu:size-3.5" />
    </SelectPrimitive.ScrollUpButton>
  )
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      className={cn(
        "ucu:flex ucu:cursor-default ucu:items-center ucu:justify-center ucu:py-1",
        className
      )}
      {...props}
    >
      <ChevronDownIcon className="ucu:size-3.5" />
    </SelectPrimitive.ScrollDownButton>
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
