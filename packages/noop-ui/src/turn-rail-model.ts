/**
 * Model of the turn rail beside the chat transcript: one tick per turn, a
 * preview card for the pointed one, and the user's bookmarked turns.
 */
import { isEmptyStoppedTurn, stripCitationMarkers } from './activity-model'
import { isQuietReply, teamMessageBatchCount } from './team-message'
import type { AgentTurn } from './types'

export type PreviewSegment = { text: string; bold: boolean }
export type TurnPreview = { title: string; paragraphs: PreviewSegment[][] }

/** Tick widths by distance from the pointed tick; farther ticks keep the last one. */
export const TICK_WIDTHS = [26, 21, 14, 10, 6] as const

export function tickWidth(index: number, pointed: number | null): number {
  const distance = pointed === null ? Infinity : Math.abs(index - pointed)
  return TICK_WIDTHS[Math.min(distance, TICK_WIDTHS.length - 1)]!
}

/** The turns the transcript shows, so tick N is always row N. */
export function railTurns(turns: readonly AgentTurn[]): AgentTurn[] {
  return turns.filter((turn) => !isEmptyStoppedTurn(turn))
}

export function turnPreview(turn: AgentTurn): TurnPreview {
  let title = ''
  let answer = ''
  let commentary = ''
  for (const item of turn.items) {
    if (item.type === 'userMessage' && !title) {
      title = userTitle(
        item.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
      )
    } else if (item.type === 'agentMessage' && item.text.trim() && !isQuietReply(item.text)) {
      if (item.phase === 'commentary') commentary = stripCitationMarkers(item.text)
      else answer = stripCitationMarkers(item.text)
    }
  }
  return {
    title: title || 'Attachment',
    paragraphs: previewParagraphs(answer || commentary),
  }
}

function userTitle(text: string): string {
  const team = teamMessageBatchCount(text)
  if (team !== null) return team === 1 ? '1 team message' : `${team} team messages`
  return text.replace(/\s+/g, ' ').trim().slice(0, 200)
}

/** The first two paragraphs of a markdown answer as plain text that keeps bold. */
export function previewParagraphs(markdown: string): PreviewSegment[][] {
  return markdown
    .replace(/^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1[^\n]*$|$(?![\s\S]))/gm, '')
    .split(/\n\s*\n/)
    .map((block) => {
      const heading = /^\s*#{1,6}\s/.test(block)
      const text = block
        .split('\n')
        .filter((line) => !/^\s*(\||[-*_]{3,}\s*$)/.test(line))
        .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, ''))
        .join(' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/`/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300)
      return text
        .split('**')
        .map((part, index) => ({ text: part, bold: heading || index % 2 === 1 }))
        .filter((segment) => segment.text)
    })
    .filter((segments) => segments.length > 0)
    .slice(0, 2)
}

// ---- bookmarks ----

export const TURN_BOOKMARKS_STORAGE_KEY = 'noop.desktop.turn-bookmarks.v1'

type BookmarkStorage = Pick<Storage, 'getItem' | 'setItem'>

function readAll(storage: BookmarkStorage): Record<string, string[]> {
  try {
    const value = JSON.parse(storage.getItem(TURN_BOOKMARKS_STORAGE_KEY) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

export function readTurnBookmarks(storage: BookmarkStorage, threadId: string): string[] {
  const ids = readAll(storage)[threadId]
  return Array.isArray(ids) ? ids : []
}

/** Adds or removes the bookmark and returns the thread's bookmarks. */
export function toggleTurnBookmark(
  storage: BookmarkStorage,
  threadId: string,
  turnId: string
): string[] {
  const all = readAll(storage)
  const current = Array.isArray(all[threadId]) ? all[threadId] : []
  const next = current.includes(turnId)
    ? current.filter((id) => id !== turnId)
    : [...current, turnId]
  if (next.length > 0) all[threadId] = next
  else delete all[threadId]
  storage.setItem(TURN_BOOKMARKS_STORAGE_KEY, JSON.stringify(all))
  return next
}
