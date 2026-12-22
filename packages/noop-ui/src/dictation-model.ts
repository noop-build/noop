/** Inserts `text` over the selection [start, end) of `value`, adding a space on either side where it would touch a word. */
export function insertAtCaret(
  value: string,
  start: number,
  end: number,
  text: string
): { value: string; caret: number } {
  const insert = text.trim()
  if (!insert) return { value, caret: end }
  const before = value.slice(0, start)
  const after = value.slice(end)
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^\s/.test(after) ? ' ' : ''
  const piece = `${lead}${insert}${trail}`
  return { value: `${before}${piece}${after}`, caret: before.length + lead.length + insert.length }
}

/** Averages the channels into one. */
export function downmixToMono(channels: readonly Float32Array[]): Float32Array {
  const first = channels[0]
  if (!first) return new Float32Array(0)
  if (channels.length === 1) return first
  const mono = new Float32Array(first.length)
  for (const channel of channels) {
    for (let i = 0; i < mono.length; i += 1) mono[i]! += (channel[i] ?? 0) / channels.length
  }
  return mono
}

/** A 0..1 input level from time-domain samples (square root of the RMS, so quiet speech still shows). */
export function inputLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length)) * 1.8)
}
