import * as React from "react"
import { createFrameThrottle } from "../../frame-throttle"
import { cn } from "../../lib/utils"

type Hsv = { h: number; s: number; v: number }

const HEX_PATTERN = /^[0-9a-f]{6}$/i

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

/** `#rrggbb` (any case, `#` optional) to HSV with h in [0, 360], s and v in [0, 100]; null if invalid. */
function hexToHsv(hex: string): Hsv | null {
  const raw = hex.trim().replace(/^#/, "")
  if (!HEX_PATTERN.test(raw)) return null
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(raw.slice(i, i + 2), 16) / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  let h = 0
  if (d) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h = (h * 60 + 360) % 360
  }
  return { h, s: max ? (d / max) * 100 : 0, v: max * 100 }
}

/** HSV to lowercase `#rrggbb`. */
function hsvToHex({ h, s, v }: Hsv) {
  const sv = s / 100
  const vv = v / 100
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    const c = vv - vv * sv * Math.max(0, Math.min(k, 4 - k, 1))
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, "0")
  }
  return `#${f(5)}${f(3)}${f(1)}`
}

/** Arrow key deltas for a slider: 1, or 10 with Shift; null for other keys. */
function arrowDelta(event: React.KeyboardEvent): { dx: number; dy: number } | null {
  const step = event.shiftKey ? 10 : 1
  switch (event.key) {
    case "ArrowLeft":
      return { dx: -step, dy: 0 }
    case "ArrowRight":
      return { dx: step, dy: 0 }
    case "ArrowUp":
      return { dx: 0, dy: step }
    case "ArrowDown":
      return { dx: 0, dy: -step }
    default:
      return null
  }
}

/**
 * Drag handling for a picker surface: pointer capture, the rect read once at pointer down, moves
 * coalesced to one per frame, and the last position applied on release.
 */
function usePointerDrag(apply: (x: number, y: number) => void) {
  const applyRef = React.useRef(apply)
  applyRef.current = apply
  const rect = React.useRef<DOMRect | null>(null)
  const move = React.useMemo(
    () =>
      createFrameThrottle((clientX: number, clientY: number) => {
        const r = rect.current
        if (!r) return
        applyRef.current(
          clamp((clientX - r.left) / (r.width || 1), 0, 1),
          clamp((clientY - r.top) / (r.height || 1), 0, 1)
        )
      }),
    []
  )
  React.useEffect(() => () => move.cancel(), [move])

  return {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.focus()
      event.currentTarget.setPointerCapture(event.pointerId)
      rect.current = event.currentTarget.getBoundingClientRect()
      move(event.clientX, event.clientY)
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      if (rect.current) move(event.clientX, event.clientY)
    },
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
      if (!rect.current) return
      // Flush: drop the pending frame and apply the release position now.
      move.cancel()
      const r = rect.current
      rect.current = null
      applyRef.current(
        clamp((event.clientX - r.left) / (r.width || 1), 0, 1),
        clamp((event.clientY - r.top) / (r.height || 1), 0, 1)
      )
    },
    onPointerCancel: () => {
      move.cancel()
      rect.current = null
    },
  }
}

export type ColorPickerProps = {
  /** The current color, `#rrggbb` in any case. */
  value: string
  /** Called with a lowercase `#rrggbb` when the user picks a color. */
  onChange: (hex: string) => void
  className?: string
}

/**
 * A classic color picker: a saturation/brightness area, a hue slider and a `#RRGGBB` field.
 * Hue is kept locally, so it survives grays, black and white; it resyncs only when `value`
 * changes from outside.
 */
function ColorPicker({ value, onChange, className }: ColorPickerProps) {
  const [hsv, setHsv] = React.useState<Hsv>(() => hexToHsv(value) ?? { h: 0, s: 0, v: 0 })
  const hsvRef = React.useRef(hsv)
  const emitted = React.useRef(value.toLowerCase())
  const onChangeRef = React.useRef(onChange)
  onChangeRef.current = onChange
  // The hex field's text while the user is editing it; null shows the current color.
  const [draft, setDraft] = React.useState<string | null>(null)

  React.useEffect(() => {
    const next = value.toLowerCase()
    if (next === emitted.current) return
    emitted.current = next
    const parsed = hexToHsv(next)
    if (parsed) {
      hsvRef.current = parsed
      setHsv(parsed)
    }
  }, [value])

  const commit = React.useCallback((next: Hsv) => {
    hsvRef.current = next
    setHsv(next)
    const hex = hsvToHex(next)
    if (hex === emitted.current) return
    emitted.current = hex
    onChangeRef.current(hex)
  }, [])

  const area = usePointerDrag((x, y) => commit({ ...hsvRef.current, s: x * 100, v: (1 - y) * 100 }))
  const hue = usePointerDrag((x) => commit({ ...hsvRef.current, h: x * 360 }))

  const hex = hsvToHex(hsv)
  const s = Math.round(hsv.s)
  const v = Math.round(hsv.v)
  const h = Math.round(hsv.h)

  return (
    <div data-slot="color-picker" className={cn("ucu:flex ucu:w-56 ucu:flex-col ucu:gap-3", className)}>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={s}
        aria-valuetext={`Saturation ${s}%, brightness ${v}%`}
        className="ucu:relative ucu:h-36 ucu:w-full ucu:cursor-crosshair ucu:touch-none ucu:rounded-md ucu:outline-none ucu:ring-offset-2 ucu:ring-offset-popover ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring"
        style={{
          background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`,
        }}
        {...area}
        onKeyDown={(event) => {
          const delta = arrowDelta(event)
          if (!delta) return
          event.preventDefault()
          const cur = hsvRef.current
          commit({ ...cur, s: clamp(Math.round(cur.s) + delta.dx, 0, 100), v: clamp(Math.round(cur.v) + delta.dy, 0, 100) })
        }}
      >
        <span
          aria-hidden="true"
          className="ucu:pointer-events-none ucu:absolute ucu:size-3.5 ucu:-translate-x-1/2 ucu:-translate-y-1/2 ucu:rounded-full ucu:border-2 ucu:border-white"
          style={{
            left: `${hsv.s}%`,
            top: `${100 - hsv.v}%`,
            background: hex,
            boxShadow: "0 0 0 1px rgb(0 0 0 / 0.35), inset 0 0 0 1px rgb(0 0 0 / 0.15)",
          }}
        />
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={h}
        aria-valuetext={`Hue ${h} degrees`}
        className="ucu:relative ucu:h-3 ucu:w-full ucu:cursor-pointer ucu:touch-none ucu:rounded-full ucu:outline-none ucu:ring-offset-2 ucu:ring-offset-popover ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring"
        style={{
          background:
            "linear-gradient(to right, #f00 0%, #ff0 16.67%, #0f0 33.33%, #0ff 50%, #00f 66.67%, #f0f 83.33%, #f00 100%)",
        }}
        {...hue}
        onKeyDown={(event) => {
          const delta = arrowDelta(event)
          if (!delta) return
          event.preventDefault()
          const cur = hsvRef.current
          commit({ ...cur, h: clamp(Math.round(cur.h) + delta.dx + delta.dy, 0, 360) })
        }}
      >
        <span
          aria-hidden="true"
          className="ucu:pointer-events-none ucu:absolute ucu:top-1/2 ucu:size-3.5 ucu:-translate-x-1/2 ucu:-translate-y-1/2 ucu:rounded-full ucu:border-2 ucu:border-white"
          style={{
            left: `${(hsv.h / 360) * 100}%`,
            background: `hsl(${hsv.h} 100% 50%)`,
            boxShadow: "0 0 0 1px rgb(0 0 0 / 0.35)",
          }}
        />
      </div>
      <div className="ucu:flex ucu:items-center ucu:gap-2">
        <span
          aria-hidden="true"
          className="ucu:size-7 ucu:shrink-0 ucu:rounded-md ucu:border ucu:border-border"
          style={{ background: hex }}
        />
        <input
          type="text"
          aria-label="Hex color"
          spellCheck={false}
          autoComplete="off"
          maxLength={9}
          value={draft ?? hex.toUpperCase()}
          onChange={(event) => {
            const text = event.target.value
            setDraft(text)
            const parsed = hexToHsv(text)
            if (parsed) commit(parsed)
          }}
          onBlur={() => setDraft(null)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return
            // Never submit a surrounding form or trigger a dialog's default action.
            event.preventDefault()
            event.stopPropagation()
            setDraft(null)
          }}
          className="ucu:flex ucu:h-7 ucu:w-full ucu:min-w-0 ucu:rounded-md ucu:border ucu:border-input ucu:bg-field ucu:px-2 ucu:font-mono ucu:text-xs ucu:text-foreground ucu:uppercase ucu:outline-none ucu:transition-[color,box-shadow,border-color] ucu:focus-visible:border-ring ucu:focus-visible:ring-[3px] ucu:focus-visible:ring-ring/30"
        />
      </div>
    </div>
  )
}

export { ColorPicker }
