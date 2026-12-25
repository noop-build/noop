import { useCallback, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Alert } from 'react-native'
import { ActionSheet } from '@noop-ui/mobile/ActionSheet'
import { ConfirmDialog } from '@noop-ui/mobile/ConfirmDialog'
import { getHostListActionSheetActions } from '../host-list-action-sheet-actions'
import { removeHostAndCloseClient } from '../host-catalog/host-removal-lifecycle'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { HostCatalogEntry, HostProfile } from '../host-catalog/host-profile'
import { useOpenMobileHostEdit } from '../host-screen/use-open-mobile-host-edit'
import { MobileHomeHostList } from '../home/MobileHomeHostList'
import type { MobileHomeData } from '../home/use-mobile-home-data'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerMediumImpact } from '@noop-ui/mobile/platform/haptics'
import {
  useDisconnectHostClient,
  useForceReconnect,
  useForgetHostClient
} from '../transport/connection/host-client-hooks'
import { mobileConnectionPathLabel } from '../transport/connection/mobile-connection-path-label'
import { hostEndpointLabel } from '../transport/hosts/host-endpoint-label'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'

/** The paired desktops with their connection, address and actions, then "Pair a Desktop". */
export function SettingsRemoteSection(props: { data: MobileHomeData }) {
  const t = useMobileTranslation()
  const { data } = props
  const { router, setHostCatalog } = data
  const openMobileHostEdit = useOpenMobileHostEdit()
  const disconnectHostClient = useDisconnectHostClient()
  const forgetHostClient = useForgetHostClient()
  const forceReconnectHost = useForceReconnect()
  const queryClient = useQueryClient()
  const [actionTarget, setActionTarget] = useState<HostProfile | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<{ id: string; name: string } | null>(null)

  const openHost = useCallback(
    (host: HostCatalogEntry) => {
      if (host.credentialStatus === 'missing') {
        router.push('/pair-scan')
      } else if (host.credentialStatus === 'temporarily-unavailable') {
        void loadHostCatalog()
          .then(setHostCatalog)
          .catch(() =>
            Alert.alert(
              t('home.screen.pairingCheckFailed', 'Could not check pairing'),
              t('home.screen.tryAgain', 'Please try again.')
            )
          )
      } else {
        router.push(`/h/${host.id}`)
      }
    },
    [router, setHostCatalog, t]
  )

  const openHostActions = useCallback((host: HostCatalogEntry) => {
    triggerMediumImpact()
    if (host.profile) {
      setActionTarget(host.profile)
    } else {
      setConfirmRemove(host)
    }
  }, [])

  const pairDesktop = useCallback(() => router.push('/pair-scan'), [router])

  async function handleRemove(): Promise<void> {
    if (!confirmRemove) {
      return
    }
    const host = confirmRemove
    try {
      await removeHostAndCloseClient(host.id, forgetHostClient, queryClient)
      setConfirmRemove(null)
      setHostCatalog(await loadHostCatalog())
    } catch {
      setConfirmRemove(host)
      Alert.alert(
        t('home.screen.removeHostFailed', 'Could not remove host'),
        t('home.screen.tryAgain', 'Please try again.')
      )
    }
  }

  const actionTargetPath = actionTarget ? data.hostConnections[actionTarget.id]?.path : undefined
  const actionTargetConnected =
    actionTarget != null && data.hostStates[actionTarget.id] === 'connected'

  return (
    <>
      <MobileHomeHostList
        autoConnectHostIds={data.autoConnectHostIds}
        first
        hostAttempts={data.hostAttempts}
        hostLastConnected={data.hostLastConnected}
        hostConnections={data.hostConnections}
        hosts={data.sortedHostCatalog}
        hostStates={data.hostStates}
        worktreeInfo={data.worktreeInfo}
        onOpen={openHost}
        onOpenActions={openHostActions}
        onPairDesktop={pairDesktop}
      />
      <ActionSheet
        visible={actionTarget != null}
        title={actionTarget?.name}
        message={
          actionTarget
            ? [
                actionTargetConnected && actionTargetPath
                  ? mobileConnectionPathLabel(actionTargetPath)
                  : null,
                hostEndpointLabel(actionTarget.endpoint)
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        actions={getHostListActionSheetActions({
          host: actionTarget,
          state: actionTarget
            ? resolveHomeHostConnectionState(
                actionTarget.id,
                data.hostStates[actionTarget.id],
                data.autoConnectHostIds
              )
            : 'disconnected',
          hasEverConnected: actionTarget
            ? (data.hostLastConnected[actionTarget.id] ?? null) != null
            : false,
          onDismiss: () => setActionTarget(null),
          onReconnect: (hostId) => void forceReconnectHost?.(hostId),
          onDisconnect: disconnectHostClient,
          onDiagnostics: (hostId) => router.push({ pathname: '/connection-log', params: { hostId } }),
          onEdit: openMobileHostEdit,
          onRemove: (host) => setConfirmRemove(host)
        })}
        onClose={() => setActionTarget(null)}
      />
      <ConfirmDialog
        cancelLabel={t('common.cancel', 'Cancel')}
        visible={confirmRemove != null}
        title={t('home.screen.removeHostTitle', 'Remove Host')}
        message={t('home.screen.removeHostMessage', 'Remove "{{name}}"? You can re-pair later.', {
          name: confirmRemove?.name
        })}
        confirmLabel={t('common.remove', 'Remove')}
        destructive
        onConfirm={() => void handleRemove()}
        onCancel={() => setConfirmRemove(null)}
      />
    </>
  )
}
