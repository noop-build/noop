import * as React from "react"
import { cn } from "../../lib/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "ucu:flex ucu:h-8 ucu:w-full ucu:min-w-0 ucu:rounded-md ucu:border ucu:border-input ucu:bg-field ucu:px-2.5 ucu:py-1 ucu:text-xs ucu:text-foreground ucu:shadow-2xs ucu:transition-[color,box-shadow,border-color] ucu:outline-none ucu:selection:bg-primary ucu:selection:text-primary-foreground ucu:file:inline-flex ucu:file:h-7 ucu:file:border-0 ucu:file:bg-transparent ucu:file:text-xs ucu:file:font-medium ucu:file:text-foreground ucu:placeholder:text-muted-foreground ucu:focus-visible:border-ring ucu:focus-visible:ring-[3px] ucu:focus-visible:ring-ring/30 ucu:disabled:pointer-events-none ucu:disabled:cursor-not-allowed ucu:disabled:opacity-50 ucu:aria-invalid:border-destructive ucu:aria-invalid:ring-destructive/20",
        className
      )}
      {...props}
    />
  )
}

export { Input }
