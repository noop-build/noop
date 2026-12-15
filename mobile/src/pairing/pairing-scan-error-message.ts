import type { Translate } from '../i18n/mobile-i18n'
import { NOOP_APP_ORIGIN, NOOP_GITHUB_REPO } from '../product-endpoints'

function isNoopInstallUrl(data: string): boolean {
  try {
    const url = new URL(data.trim())
    const path = url.pathname.replace(/\/$/, '')
    if (url.origin === NOOP_APP_ORIGIN || url.origin === 'https://noop.build') {
      return path === '' || path === '/download'
    }
    if (url.origin === 'https://github.com') {
      return (
        path === `/${NOOP_GITHUB_REPO}` ||
        path === `/${NOOP_GITHUB_REPO}/releases` ||
        new RegExp(
          `^/${NOOP_GITHUB_REPO}/releases/download/mobile-android-v[^/]+/app-release\\.apk$`
        ).test(path)
      )
    }
    return false
  } catch {
    return false
  }
}

export function getPairingScanErrorMessage(data: string, t: Translate): string {
  return isNoopInstallUrl(data)
    ? t(
        'app.pairScan.downloadQrCode',
        "That's the download code. Scan the pairing code in step 2 on your desktop."
      )
    : t('app.pairScan.invalidQrCode', 'Not a valid Noop QR code')
}
