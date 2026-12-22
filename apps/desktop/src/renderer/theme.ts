import type { DesktopThemeId } from '../shared/local-agents'

export function applyRendererTheme(theme: DesktopThemeId) {
  document.documentElement.dataset.theme = theme
}
