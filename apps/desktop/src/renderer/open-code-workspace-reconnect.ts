import type { DesktopOpenCodeAccessStatus } from '../shared/desktop-api'

export function shouldReconnectOpenCodeWorkspace(
  previous: DesktopOpenCodeAccessStatus['state'],
  current: DesktopOpenCodeAccessStatus['state']
): boolean {
  return (
    (previous === 'waiting' && current === 'connected') ||
    (previous === 'connected' && current !== 'connected')
  )
}
