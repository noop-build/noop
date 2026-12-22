import * as React from "react"
import { cn } from "../../lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "ucu:flex ucu:field-sizing-content ucu:min-h-16 ucu:w-full ucu:rounded-md ucu:border ucu:border-input ucu:bg-field ucu:px-2.5 ucu:py-2 ucu:text-xs ucu:text-foreground ucu:shadow-2xs ucu:transition-[color,box-shadow,border-color] ucu:outline-none ucu:placeholder:text-muted-foreground ucu:focus-visible:border-ring ucu:focus-visible:ring-[3px] ucu:focus-visible:ring-ring/30 ucu:disabled:cursor-not-allowed ucu:disabled:opacity-50 ucu:aria-invalid:border-destructive ucu:aria-invalid:ring-destructive/20",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
