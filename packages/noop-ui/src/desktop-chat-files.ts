import type { ChatHost } from './components/ChatRoot'

type ChatFiles = {
  revealChatFile(path: string): Promise<void>
  chatThumbnail(path: string): Promise<string | null>
}

function desktopChatFiles(): ChatFiles | undefined {
  return (globalThis as { noopDesktop?: { workspace?: ChatFiles } }).noopDesktop?.workspace
}

/** The Noop Desktop bridge as a ChatRoot host; undefined outside Desktop. */
export function desktopChatHost(): ChatHost | undefined {
  const files = desktopChatFiles()
  if (!files) return undefined
  return {
    openLocalLink: (href) => void files.revealChatFile(href),
    resolveLocalImage: (src) =>
      files.chatThumbnail(decodeURIComponent(new URL(src).pathname).replace(/^\/([A-Za-z]:)/, '$1')),
  }
}
