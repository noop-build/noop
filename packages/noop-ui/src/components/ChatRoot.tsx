import {
  createContext,
  useContext,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { PortalContainerProvider } from './ui/portal-container'
import { cn } from '../lib/utils'

/** Host hooks for things a browser page cannot do on its own (e.g. local files in a desktop app). */
export type ChatHost = {
  /** Called for links to absolute local paths (`/…` or `C:\…`); they render as buttons when set. */
  openLocalLink?: (href: string) => void
  /** Resolves a `file://` image to a displayable URL; `null` shows the alt text. */
  resolveLocalImage?: (src: string) => Promise<string | null>
}

export const ChatHostContext = createContext<ChatHost | null>(null)

export function useChatHost(): ChatHost | null {
  return useContext(ChatHostContext)
}

export type ChatRootProps = HTMLAttributes<HTMLDivElement> & {
  /** Built-in `dark` / `light` / `dim` / `warm`, or a host theme name its own CSS styles. Omit to inherit. */
  theme?: 'dark' | 'light' | 'dim' | 'warm' | (string & {})
  /** Light or dark for a host theme: picks light-dark() token values and dark: styles. */
  scheme?: 'light' | 'dark'
  /** Sets --chat-accent; the soft and line tints follow it. */
  accent?: string
  host?: ChatHost
  className?: string
  children?: ReactNode
}

/**
 * Theme and host scope for the chat. Popovers, menus and tooltips portal into this element,
 * so they keep its theme.
 */
export function ChatRoot({
  theme,
  scheme,
  accent,
  host,
  className,
  style,
  children,
  ...rest
}: ChatRootProps) {
  const [portal, setPortal] = useState<HTMLDivElement | null>(null)
  const rootStyle = accent
    ? ({ ...style, '--chat-accent': accent } as CSSProperties)
    : style
  return (
    <div
      {...rest}
      data-theme={theme}
      data-chat-scheme={scheme}
      style={rootStyle}
      className={cn('ucu-root', className)}
    >
      <ChatHostContext.Provider value={host ?? null}>
        <PortalContainerProvider container={portal}>{children}</PortalContainerProvider>
      </ChatHostContext.Provider>
      <div ref={setPortal} data-chat-portal="" />
    </div>
  )
}
