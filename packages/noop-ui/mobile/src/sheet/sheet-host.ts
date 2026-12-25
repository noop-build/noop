import type { EdgeInsets } from 'react-native-safe-area-context'

/** What a sheet needs from the app it runs in: system Back, the keyboard, the window and one label. */
export type SheetHost = {
  /** Claims system Back while `claim` is not null; returning true consumes the press. */
  useBackClaim: (claim: (() => boolean) | null) => void
  /** The keyboard as events; iOS reports `will`, Android `did`. Returns an unsubscribe. */
  subscribeKeyboard: (
    onShow: (height: number, duration: number) => void,
    onHide: (duration: number) => void
  ) => () => void
  /** The keyboard's current height, to seed a sheet that opens under an open keyboard. */
  currentKeyboardHeight: () => number
  /** Safe-area insets of the whole window; a sheet draws in its own window. */
  useWindowInsets: () => EdgeInsets
  /** Whether the window is wide enough to center a sheet, and the width it is capped at there. */
  useWideLayout: () => { isWideLayout: boolean; modalMaxWidth: number }
  /** The spoken name of the grabber, which dismisses the sheet. */
  useDismissLabel: () => string
}

let host: SheetHost | null = null

export function setSheetHost(next: SheetHost): void {
  host = next
}

export function sheetHost(): SheetHost {
  if (host === null) {
    throw new Error('setSheetHost must run before a Sheet renders')
  }
  return host
}
