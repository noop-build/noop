import type { MobileSessionController } from './use-mobile-session-controller'

// Markdown, file, browser and chat tabs bring their own input; only terminals get the dock and its keys.
// A bot's chat never has a terminal, even before its tabs load.
export function sessionCommandDockShown(
  controller: MobileSessionController,
  isBotRoute: boolean
): boolean {
  return (
    !isBotRoute &&
    !controller.activeMarkdownTab &&
    !controller.activeFileTab &&
    !controller.activeBrowserTab &&
    !controller.showNativeChat
  )
}
