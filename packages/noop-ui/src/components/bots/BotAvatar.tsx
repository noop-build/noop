import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react'
import { cn } from '../../lib/utils'
import { botAvatarColors, resolveBotAvatar, type BotAvatarValue } from '../../bot-avatar'
import {
  avatarMarkup,
  hasAvatarDriver,
  registerAvatar,
  setAvatarMode,
  unregisterAvatar,
} from '../../lib/bot-avatars/scheduler'
import type { AgentHarnessId } from '../../catalog'
import { LocalAgentIcon } from '../LocalAgentIcon'

export type BotAvatarProps = {
  bot?: { botId: string; avatar?: string | null; harness?: string } | null
  /** A preset name or a custom lowercase `#rrggbb`. */
  palette?: BotAvatarValue
  harness?: string
  size?: number
  running?: boolean
  ring?: boolean
  /** No motion at all, not even the hover reaction. For avatars of finished history. */
  still?: boolean
  className?: string
}

/**
 * A bot's avatar: its harness logo on a tile in its palette or custom color. It is still unless the bot is running
 * or the pointer enters its row. `running` plays one of its two running styles, picked at random per run; `ring` adds the rotating ring (only for the running bot
 * the user is viewing). `still` never registers with the scheduler, so the logo stays put.
 * A harness without a logo driver shows its static icon.
 */
export function BotAvatar({
  bot,
  palette,
  harness,
  size = 36,
  running = false,
  ring = false,
  still = false,
  className,
}: BotAvatarProps) {
  const id = harness ?? bot?.harness ?? ''
  const pal = palette ?? resolveBotAvatar({ botId: bot?.botId ?? '', avatar: bot?.avatar ?? null }).palette
  const animated = hasAvatarDriver(id)
  // The markup does not depend on the color (CSS variables below), so a color change keeps the parts.
  const html = useMemo(() => (animated ? avatarMarkup(id, size) : ''), [animated, id, size])
  const ref = useRef<HTMLSpanElement>(null)

  // Register after the markup lands; a new markup string is a new set of parts.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !html || still) return
    registerAvatar(el)
    return () => unregisterAvatar(el)
  }, [html, still])

  useEffect(() => {
    if (ref.current && html && !still) setAvatarMode(ref.current, running ? 'running' : 'idle')
  }, [running, html, still])

  if (!animated) {
    return <LocalAgentIcon agentId={id as AgentHarnessId} size={size} className={className} />
  }

  const {
    stops: [hi, lo],
    mark,
  } = botAvatarColors(pal)
  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={cn('av ucu:select-none', className)}
      data-id={id}
      data-mode="idle"
      data-ring={ring ? '' : undefined}
      style={{ '--s': `${size}px`, '--hi': hi, '--lo': lo, '--mark': mark } as CSSProperties}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
