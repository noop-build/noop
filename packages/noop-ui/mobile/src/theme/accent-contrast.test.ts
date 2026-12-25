import { describe, expect, it } from 'vitest'
import { rgbToHex } from '../../../src/lib/color/color'
import {
  accentFromColor,
  blueAccent,
  coralAccent,
  paletteFor,
  type Accent,
  type ThemeBase
} from './theme'

// WCAG relative luminance of a #rrggbb color.
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

const presets: [string, Accent][] = [
  ['blue', blueAccent],
  ['coral', coralAccent]
]
const bases: ThemeBase[] = ['light', 'dark']

// 4.5:1 is body-size text: accent text on the page and on a sheet, and labels on an accent fill.
describe.each(presets)('the %s accent', (_name, accent) => {
  it.each(bases)('keeps 4.5:1 in %s', (base) => {
    const palette = paletteFor({ base, accent })
    expect(contrast(palette.accentText, palette.bgBase)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(palette.accentText, palette.sheetSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(palette.onAccent, palette.accent)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('accentFromColor', () => {
  const steps = Array.from({ length: 18 }, (_, i) => i * 15)
  const sweep = steps.flatMap((r) =>
    steps.flatMap((g) => steps.map((b) => rgbToHex([r, g, b])))
  )
  const named = ['#000000', '#ffffff', '#808080', '#777777', '#999999', '#ffff00', '#ffd400']

  it('keeps every role readable for a dense sweep of colors in both bases', () => {
    for (const hex of [...sweep, ...named]) {
      const accent = accentFromColor(hex)
      for (const base of bases) {
        const palette = paletteFor({ base, accent })
        const roles = accent[base]
        expect(roles.accent).toMatch(/^#[0-9a-f]{6}$/)
        expect(roles.accentText).toMatch(/^#[0-9a-f]{6}$/)
        expect(['#ffffff', '#202020']).toContain(roles.onAccent)
        expect(contrast(roles.onAccent, roles.accent)).toBeGreaterThanOrEqual(4.5)
        for (const surface of [palette.bgBase, palette.sheetSurface, palette.sheetGroup]) {
          expect(contrast(roles.accent, surface)).toBeGreaterThanOrEqual(3)
          expect(contrast(roles.accentText, surface)).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  it('leaves a color that already reads well exact, preferring white ink', () => {
    const light = accentFromColor('#225BE3').light
    expect(light).toEqual({
      accent: '#225be3',
      onAccent: '#ffffff',
      accentText: '#225be3',
      accentSoft: 'rgba(34, 91, 227, 0.12)'
    })
    const dark = accentFromColor('#ff695a').dark
    expect(dark).toEqual({
      accent: '#ff695a',
      onAccent: '#202020',
      accentText: '#ff695a',
      accentSoft: 'rgba(255, 105, 90, 0.2)'
    })
  })
})
