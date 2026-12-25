import { CircleAlert, SearchX, WifiOff } from 'lucide-react-native'
import { StateView, type StateDetails } from '@noop-ui/mobile/StateView'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { describeLoadError } from './load-error-description'

// The app's recurring states, built on StateView with the app's own wording.

/** Raw failure text behind the app's Details toggle, or null when there is none. */
export function stateDetails(text: string | null | undefined, t: Translate): StateDetails | null {
  return text
    ? {
        text,
        showLabel: t('common.details', 'Details'),
        hideLabel: t('common.hideDetails', 'Hide details')
      }
    : null
}

/** A failed load: the translated reason, raw text behind Details, and Retry when it can help. */
export function MobileLoadErrorState({
  error,
  title,
  onRetry,
  bottomInset
}: {
  error: unknown
  title?: string
  onRetry?: (() => void) | null
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  const { message, details } = describeLoadError(error, t)
  return (
    <StateView
      icon={CircleAlert}
      title={title ?? t('common.loadError.title', 'Unable to Load')}
      message={message}
      details={stateDetails(details, t)}
      action={onRetry ? { label: t('common.retry', 'Retry'), onPress: onRetry } : null}
      bottomInset={bottomInset}
    />
  )
}

/** The host is unreachable and the screen has nothing to show: say so and offer a reconnect. */
export function MobileOfflineState({
  hostName,
  message,
  onReconnect,
  bottomInset
}: {
  hostName?: string | null
  /** Replaces the default advice, e.g. with when the stored data around this state was read. */
  message?: string
  onReconnect?: (() => void) | null
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  return (
    <StateView
      icon={WifiOff}
      title={
        hostName
          ? t('common.offline.waitingFor', 'Waiting for {{host}}', { host: hostName })
          : t('common.offline.waiting', 'Waiting for desktop')
      }
      message={
        message ??
        t('common.offline.message', 'Check that your computer is awake and Noop is running.')
      }
      action={
        onReconnect
          ? { label: t('common.offline.reconnect', 'Reconnect'), onPress: onReconnect }
          : null
      }
      bottomInset={bottomInset}
    />
  )
}

/** A search or filter that matched nothing, with the way back out. */
export function MobileNoMatchState({
  message,
  onClear,
  clearLabel,
  bottomInset
}: {
  message?: string
  onClear?: (() => void) | null
  clearLabel?: string
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  return (
    <StateView
      icon={SearchX}
      title={t('common.noMatch.title', 'No matches')}
      message={message}
      action={
        onClear
          ? {
              label: clearLabel ?? t('common.noMatch.clearSearch', 'Clear search'),
              onPress: onClear
            }
          : null
      }
      bottomInset={bottomInset}
    />
  )
}
