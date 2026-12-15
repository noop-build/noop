type ChatFiles = {
  revealChatFile(path: string): Promise<void>
  chatThumbnail(path: string): Promise<string | null>
}

export function desktopChatFiles(): ChatFiles | undefined {
  return (globalThis as { noopDesktop?: { workspace?: ChatFiles } }).noopDesktop?.workspace
}
