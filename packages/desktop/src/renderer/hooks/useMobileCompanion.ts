import { useEffect, useState } from 'react'
import type { MobileCompanionStatus } from '../../shared/desktop-api'

export function useMobileCompanion() {
  const [status, setStatus] = useState<MobileCompanionStatus | null>(null)

  useEffect(() => {
    let mounted = true
    const unsubscribe = window.noopDesktop.mobileCompanion.onChange((next) => {
      if (mounted) setStatus(next)
    })
    void window.noopDesktop.mobileCompanion
      .getStatus()
      .then((initial) => {
        if (mounted) setStatus(initial)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  return {
    status,
    createOffer: async () => setStatus(await window.noopDesktop.mobileCompanion.createOffer()),
    removeDevice: async (deviceId: string) =>
      setStatus(await window.noopDesktop.mobileCompanion.removeDevice(deviceId)),
  }
}
