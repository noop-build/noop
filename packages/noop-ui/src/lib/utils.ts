import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The package's utilities carry the `ucu:` prefix; merge conflicts among those.
const twMerge = extendTailwindMerge({ prefix: 'ucu' })

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
