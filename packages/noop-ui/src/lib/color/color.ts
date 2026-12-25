// Color math shared by every Noop UI library: hex, HSV and WCAG contrast.
// Dependency-free and DOM-free on purpose: mobile imports this file by path.

/** h in [0, 360], s and v in [0, 100]. */
export type Hsv = { h: number; s: number; v: number }

const HEX_PATTERN = /^[0-9a-f]{6}$/i

/** The red, green and blue channels (0-255) of a `#rrggbb` color. */
export function hexToRgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}

/** Channels (0-255, rounded) to lowercase `#rrggbb`. */
export function rgbToHex(rgb: readonly number[]): string {
  return `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`
}

/** `#rrggbb` (any case, `#` optional) to HSV; null if invalid. */
export function hexToHsv(hex: string): Hsv | null {
  const raw = hex.trim().replace(/^#/, '')
  if (!HEX_PATTERN.test(raw)) return null
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(raw.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ]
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
export function hsvToHex({ h, s, v }: Hsv): string {
  const sv = s / 100
  const vv = v / 100
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    const c = vv - vv * sv * Math.max(0, Math.min(k, 4 - k, 1))
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${f(5)}${f(3)}${f(1)}`
}

/** WCAG relative luminance of a `#rrggbb` color. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio between two `#rrggbb` colors, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}
