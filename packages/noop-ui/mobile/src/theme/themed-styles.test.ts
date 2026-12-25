import { afterEach, expect, it, vi } from 'vitest'
import {
  blueAccent,
  colors,
  coralAccent,
  paletteFor,
  setThemeAccent,
  setThemeBase
} from './theme'
import { themedStyles } from './themed-styles'

vi.mock('react-native', () => ({ StyleSheet: { create: <T>(styles: T): T => styles } }))

afterEach(() => {
  setThemeBase('dark')
  setThemeAccent(blueAccent)
})

it('serves each base its own stylesheet, including ones built before the switch', () => {
  const styles = themedStyles(() => ({ row: { backgroundColor: colors.bgBase } }))
  const merged = themedStyles(() => ({ ...styles }))
  expect(merged.row.backgroundColor).toBe(paletteFor({ base: 'dark', accent: blueAccent }).bgBase)

  setThemeBase('light')
  expect(styles.row.backgroundColor).toBe(paletteFor({ base: 'light', accent: blueAccent }).bgBase)
  expect(merged.row.backgroundColor).toBe(paletteFor({ base: 'light', accent: blueAccent }).bgBase)

  setThemeBase('dark')
  expect(merged.row.backgroundColor).toBe(paletteFor({ base: 'dark', accent: blueAccent }).bgBase)
})

it('rebuilds styles when only the accent changes', () => {
  const styles = themedStyles(() => ({ fill: { backgroundColor: colors.accent } }))
  expect(styles.fill.backgroundColor).toBe(paletteFor({ base: 'dark', accent: blueAccent }).accent)

  setThemeAccent(coralAccent)
  expect(styles.fill.backgroundColor).toBe(paletteFor({ base: 'dark', accent: coralAccent }).accent)
})
