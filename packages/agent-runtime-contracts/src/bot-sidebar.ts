// The bot sidebar's persisted layout (docs/design/bot-sidebar.md §5.2). Types only.

export type SidebarSection = {
  id: string
  name: string
  collapsed: boolean
  botIds: string[]
}

/**
 * The bot sidebar's layout: sections, pinned/hidden/expanded bots, archived
 * chats, last-viewed times and chat title overrides. One file in the desktop
 * state directory, owned by main.
 */
export type SidebarState = {
  sections: SidebarSection[]
  pinnedBotIds: string[]
  hiddenBotIds: string[]
  expandedBotIds: string[]
  /** threadId → ISO time it was archived. */
  archivedThreadIds: Record<string, string>
  /** threadId → ISO time the user last viewed it. */
  lastViewedAt: Record<string, string>
  /** threadId → user-chosen title. */
  threadTitles: Record<string, string>
  /** teamId → user-chosen group title. */
  groupTitles: Record<string, string>
}

export type SidebarStatePatch = Partial<SidebarState>
