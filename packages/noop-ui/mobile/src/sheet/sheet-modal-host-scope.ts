import { createContext, useContext, useEffect, useRef } from 'react'

type SheetModalHostScope = {
  /** False only while a self-showing host is down; its drawers render nothing until it is up. */
  shown: boolean
  /** Keeps a self-showing host up; null when the caller owns `visible`. */
  hold: (() => () => void) | null
  claimBack: (dismiss: () => void) => () => void
}

export const SheetModalHostContext = createContext<SheetModalHostScope | null>(null)

// Inside shared SheetModalHost, skip per-drawer native Modal; host owns the sole window.
export function useSheetModalHost(): SheetModalHostScope | null {
  return useContext(SheetModalHostContext)
}

/** Back on the host's Modal reaches the host, not BackHandler; the newest claim takes it. */
export function useSheetModalHostBackClaim(dismiss: (() => void) | null): void {
  const claimBack = useContext(SheetModalHostContext)?.claimBack
  const latest = useRef(dismiss)
  useEffect(() => {
    latest.current = dismiss
  })
  const claimed = dismiss !== null
  useEffect(() => {
    if (!claimBack || !claimed) {
      return
    }
    return claimBack(() => latest.current?.())
  }, [claimBack, claimed])
}
