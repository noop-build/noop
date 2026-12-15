// The bot sidebar's stored layout (docs/design/bot-sidebar.md §5.2): main reads
// and writes it (core/sidebar-store). The sidebar's view model lives in
// @noop-build/unified-chat-ui (bot-sidebar-model). No Node or DOM imports.

import type {
  SidebarSection,
  SidebarState,
  SidebarStatePatch,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }

export type { SidebarSection, SidebarState, SidebarStatePatch }

export const SIDEBAR_STATE_KEYS = [
  'sections',
  'pinnedBotIds',
  'hiddenBotIds',
  'expandedBotIds',
  'archivedThreadIds',
  'lastViewedAt',
  'threadTitles',
  'groupTitles',
] as const

export function emptySidebarState(): SidebarState {
  return {
    sections: [],
    pinnedBotIds: [],
    hiddenBotIds: [],
    expandedBotIds: [],
    archivedThreadIds: {},
    lastViewedAt: {},
    threadTitles: {},
    groupTitles: {},
  }
}

/** Keep only well-formed fields; anything else falls back to empty. */
export function normalizeSidebarState(value: unknown): SidebarState {
  const v = isRecord(value) ? value : {}
  return {
    sections: Array.isArray(v.sections)
      ? v.sections.flatMap((section): SidebarSection[] =>
          isRecord(section) && typeof section.id === 'string' && typeof section.name === 'string'
            ? [
                {
                  id: section.id,
                  name: section.name,
                  collapsed: section.collapsed === true,
                  botIds: stringArray(section.botIds),
                },
              ]
            : []
        )
      : [],
    pinnedBotIds: stringArray(v.pinnedBotIds),
    hiddenBotIds: stringArray(v.hiddenBotIds),
    expandedBotIds: stringArray(v.expandedBotIds),
    archivedThreadIds: stringRecord(v.archivedThreadIds),
    lastViewedAt: stringRecord(v.lastViewedAt),
    threadTitles: stringRecord(v.threadTitles),
    groupTitles: stringRecord(v.groupTitles),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is string => typeof item === 'string'))]
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) if (typeof item === 'string') out[key] = item
  return out
}
