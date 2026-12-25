// The page asks its native shell through a notify: Expo’s web fallback clicks a hidden checkbox on iOS, disrupting long presses.
// Publish outside React for plain-function callers; ungranted haptics stay quiet to avoid logging every list tap.
export type HapticsKind = 'mediumImpact' | 'selection' | 'success' | 'error' | 'edgeBump'

type HapticsNotifier = (kind: HapticsKind) => boolean

let post: HapticsNotifier = () => false

export function publishHapticsNotifier(notify: HapticsNotifier): void {
  post = notify
}

export function triggerMediumImpact(): void {
  post('mediumImpact')
}

export function triggerSelection(): void {
  post('selection')
}

export function triggerSuccess(): void {
  post('success')
}

export function triggerError(): void {
  post('error')
}

export function triggerEdgeBump(): void {
  post('edgeBump')
}
