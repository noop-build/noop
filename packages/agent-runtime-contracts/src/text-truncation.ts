// Shared output truncation. Errors usually explain themselves at the start
// (the command, the first failure) and finish at the end (exit status, the
// last stack frame), so keeping only the tail drops the cause. truncateMiddle
// keeps both ends and says how much was cut.

export type TruncateMiddleOptions = {
  /** Share of the budget kept from the start, 0..1. Default 0.5. */
  headRatio?: number
}

export function truncationMarker(omitted: number): string {
  return `\n…[${omitted} chars truncated]…\n`
}

/**
 * Returns `text` unchanged when it fits in `maxChars`; otherwise keeps a head
 * and a tail joined by a marker naming how many characters were removed. The
 * result never exceeds `maxChars` (unless `maxChars` is smaller than the
 * marker itself, in which case a plain head cut is returned).
 */
export function truncateMiddle(text: string, maxChars: number, options: TruncateMiddleOptions = {}): string {
  if (!Number.isFinite(maxChars) || maxChars < 0) return text
  const limit = Math.floor(maxChars)
  if (text.length <= limit) return text
  const headRatio = Math.min(1, Math.max(0, options.headRatio ?? 0.5))
  // The marker length depends on the omitted count; size it for the worst case.
  const markerLength = truncationMarker(text.length).length
  const budget = limit - markerLength
  if (budget <= 0) return text.slice(0, limit)
  const headLength = Math.floor(budget * headRatio)
  const tailLength = budget - headLength
  const omitted = text.length - headLength - tailLength
  const head = text.slice(0, headLength)
  const tail = tailLength > 0 ? text.slice(text.length - tailLength) : ''
  return `${head}${truncationMarker(omitted)}${tail}`
}

/**
 * Bounded accumulator for streamed output (a child's stderr, say). Keeps the
 * first and the last `maxChars` characters seen, so `text` equals
 * `truncateMiddle(<everything appended>, maxChars, options)` while memory stays
 * at most 2 * maxChars. Re-truncating an accumulating string instead would
 * lose the real omitted count.
 */
export class HeadTailBuffer {
  readonly #maxChars: number
  readonly #options: TruncateMiddleOptions
  #head = ''
  #tail = ''
  #total = 0

  constructor(maxChars: number, options: TruncateMiddleOptions = {}) {
    this.#maxChars = Math.max(0, Math.floor(maxChars))
    this.#options = options
  }

  append(chunk: string): void {
    if (!chunk) return
    this.#total += chunk.length
    if (this.#head.length < this.#maxChars) {
      this.#head += chunk.slice(0, this.#maxChars - this.#head.length)
    }
    this.#tail = `${this.#tail}${chunk}`
    if (this.#tail.length > this.#maxChars) this.#tail = this.#tail.slice(this.#tail.length - this.#maxChars)
  }

  get text(): string {
    if (this.#total <= this.#maxChars) return this.#head
    const limit = this.#maxChars
    const headRatio = Math.min(1, Math.max(0, this.#options.headRatio ?? 0.5))
    const budget = limit - truncationMarker(this.#total).length
    if (budget <= 0) return this.#head.slice(0, limit)
    const headLength = Math.floor(budget * headRatio)
    const tailLength = budget - headLength
    const tail = tailLength > 0 ? this.#tail.slice(this.#tail.length - tailLength) : ''
    return `${this.#head.slice(0, headLength)}${truncationMarker(this.#total - headLength - tailLength)}${tail}`
  }

  toString(): string {
    return this.text
  }
}
