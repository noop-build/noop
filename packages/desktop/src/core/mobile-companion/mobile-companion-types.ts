// Renderer-safe types for the mobile companion IPC surface (no runtime imports).

export type MobileCompanionDevice = {
  deviceId: string
  name: string
  pairedAt: string
  lastSeenAt: string | null
}

export type MobileCompanionPairingOffer = {
  /** `noop://pair?code=<code>` deep link; also what the QR encodes. */
  deepLink: string
  qrDataUrl: string
  endpoint: string
  expiresAt: number
}

export type MobileCompanionStatus = {
  listening: { host: string; port: number } | null
  pendingOffer: MobileCompanionPairingOffer | null
  devices: MobileCompanionDevice[]
}
