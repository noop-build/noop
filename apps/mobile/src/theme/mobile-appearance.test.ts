import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ values: new Map<string, string>() }))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      storage.values.set(key, value)
    }
  }
}))
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Appearance: {
    getColorScheme: () => 'light',
    setColorScheme: () => {},
    addChangeListener: () => ({ remove: () => {} })
  }
}))

async function load() {
  vi.resetModules()
  const appearance = await import('./mobile-appearance')
  const theme = await import('@noop-ui/mobile/theme/theme')
  return { appearance, theme }
}

describe('accent preference', () => {
  beforeEach(() => {
    storage.values.clear()
  })

  it('accepts the presets and lowercase #rrggbb only', async () => {
    const { appearance } = await load()
    for (const value of ['blue', 'coral', '#3366cc']) {
      expect(appearance.isAccentPreference(value)).toBe(true)
    }
    for (const value of ['purple', '#3366CC', '3366cc', '#36c', '#3366cc0', null, 7]) {
      expect(appearance.isAccentPreference(value)).toBe(false)
    }
  })

  it('restores a saved custom color', async () => {
    storage.values.set('orca:accent', '#3366cc')
    const { appearance, theme } = await load()
    await appearance.startMobileAppearance()
    expect(theme.getTheme().accent).toEqual(theme.accentFromColor('#3366cc'))
  })

  it('ignores an invalid saved value and keeps blue', async () => {
    storage.values.set('orca:accent', '#ZZZZZZ')
    const { appearance, theme } = await load()
    await appearance.startMobileAppearance()
    expect(theme.getTheme().accent).toBe(theme.blueAccent)
  })

  it('saves a picked color and applies it', async () => {
    const { appearance, theme } = await load()
    await appearance.setMobileAccentPreference('#aa2299')
    expect(storage.values.get('orca:accent')).toBe('#aa2299')
    expect(theme.getTheme().accent.light.accent).toBe(theme.accentFromColor('#aa2299').light.accent)
  })
})
