import * as React from "react"
import { usePortalContainer } from "./portal-container"
import { CheckIcon, ChevronRightIcon, CircleIcon } from "lucide-react"
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui"
import { cn } from "../../lib/utils"

function DropdownMenu({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuTrigger({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      {...props}
    />
  )
}

function DropdownMenuContent({
  className,
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  const portalContainer = usePortalContainer()
  return (
    <DropdownMenuPrimitive.Portal container={portalContainer}>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(
          "ucu-root ucu:z-50 ucu:max-h-(--radix-dropdown-menu-content-available-height) ucu:min-w-[10rem] ucu:origin-(--radix-dropdown-menu-content-transform-origin) ucu:overflow-x-hidden ucu:overflow-y-auto ucu:rounded-lg ucu:border ucu:bg-popover ucu:p-1 ucu:text-popover-foreground ucu:shadow-popover ucu:data-[side=bottom]:slide-in-from-top-2 ucu:data-[side=left]:slide-in-from-right-2 ucu:data-[side=right]:slide-in-from-left-2 ucu:data-[side=top]:slide-in-from-bottom-2 ucu:data-[state=closed]:animate-out ucu:data-[state=closed]:fade-out-0 ucu:data-[state=closed]:zoom-out-95 ucu:data-[state=open]:animate-in ucu:data-[state=open]:fade-in-0 ucu:data-[state=open]:zoom-in-95",
          className
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
}

function DropdownMenuItem({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      className={cn(
        "ucu:relative ucu:flex ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-md ucu:px-2 ucu:py-1.5 ucu:text-xs ucu:outline-hidden ucu:select-none ucu:focus:bg-accent ucu:focus:text-accent-foreground ucu:data-[disabled]:pointer-events-none ucu:data-[disabled]:opacity-50 ucu:data-[inset]:pl-8 ucu:[&_svg]:pointer-events-none ucu:[&_svg]:shrink-0 ucu:[&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return (
    <DropdownMenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      {...props}
    />
  )
}

function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(
        "ucu:relative ucu:flex ucu:cursor-pointer ucu:items-start ucu:gap-2 ucu:rounded-md ucu:py-1.5 ucu:pr-7 ucu:pl-2 ucu:text-xs ucu:outline-hidden ucu:select-none ucu:focus:bg-accent ucu:focus:text-accent-foreground ucu:data-[disabled]:pointer-events-none ucu:data-[disabled]:opacity-50",
        className
      )}
      {...props}
    >
      <div className="ucu:min-w-0 ucu:flex-1">{children}</div>
      <span className="ucu:pointer-events-none ucu:absolute ucu:top-2 ucu:right-2 ucu:flex ucu:size-3.5 ucu:items-center ucu:justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon className="ucu:size-3.5 ucu:text-foreground" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
    </DropdownMenuPrimitive.RadioItem>
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(
        "ucu:relative ucu:flex ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-md ucu:py-1.5 ucu:pr-2 ucu:pl-8 ucu:text-xs ucu:outline-hidden ucu:select-none ucu:focus:bg-accent ucu:focus:text-accent-foreground ucu:data-[disabled]:pointer-events-none ucu:data-[disabled]:opacity-50",
        className
      )}
      checked={checked}
      {...props}
    >
      <span className="ucu:pointer-events-none ucu:absolute ucu:left-2 ucu:flex ucu:size-3.5 ucu:items-center ucu:justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <CircleIcon className="ucu:size-2 ucu:fill-current" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("ucu:-mx-1 ucu:my-1 ucu:h-px ucu:bg-border", className)}
      {...props}
    />
  )
}

function DropdownMenuLabel({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label>) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      className={cn("ucu:px-2 ucu:py-1 ucu:text-(length:--chat-text-xs) ucu:font-medium ucu:text-muted-foreground", className)}
      {...props}
    />
  )
}

function DropdownMenuSub({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger>) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      className={cn(
        "ucu:flex ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-md ucu:px-2 ucu:py-1.5 ucu:text-xs ucu:outline-hidden ucu:select-none ucu:focus:bg-accent ucu:focus:text-accent-foreground ucu:data-[state=open]:bg-accent ucu:[&_svg]:pointer-events-none ucu:[&_svg]:shrink-0 ucu:[&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ucu:ml-auto" />
    </DropdownMenuPrimitive.SubTrigger>
  )
}

function DropdownMenuSubContent({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  const portalContainer = usePortalContainer()
  return (
    <DropdownMenuPrimitive.Portal container={portalContainer}>
      <DropdownMenuPrimitive.SubContent
        data-slot="dropdown-menu-sub-content"
        className={cn(
          "ucu-root ucu:z-50 ucu:min-w-[10rem] ucu:overflow-hidden ucu:rounded-lg ucu:border ucu:bg-popover ucu:p-1 ucu:text-popover-foreground ucu:shadow-popover",
          className
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
}

export {
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
}
