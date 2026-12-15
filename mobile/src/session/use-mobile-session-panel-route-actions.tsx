import { useCallback, useState } from 'react'
import { Alert, type LayoutChangeEvent } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { Bot } from 'lucide-react-native'
import { startBotChat } from '../bots/bots-list-query'
import { useRouteBot } from '../bots/use-route-bot'
import { firstParam } from '../navigation/route-param-reader'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import {
  type ActivePanel,
  resolvePanelAction,
  shouldShowSessionHeaderChecksAction,
  panelRouteDescriptor
} from './session-panel-host'
import type { ActionSheetAction } from '../components/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  useWorkspaceExecutionHost,
  workspaceRouteHref,
  workspaceRouteParams
} from '../navigation/workspace-execution-host'
import type { MobileSessionPresentationModel } from './use-mobile-session-presentation'

export function useMobileSessionPanelRouteActions(scope: MobileSessionPresentationModel) {
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const {
    hostId,
    worktreeId,
    isFolderWorkspaceRoute,
    isFloatingWorkspaceRoute,
    router,
    worktreeName,
    activePanel,
    setActivePanel,
    setSessionContentRowWidth,
    canDockPanel,
    prRepoContextLoaded,
    prIsGithubRepo,
    pendingDiffNotesDelivery,
    setPendingDiffNotesDelivery,
    creating,
    creatingBrowser,
    creatingMarkdown,
    setShowCreateTabDrawer,
    createTabAgentLoadState,
    createTabAgentOptions,
    agentSessionHistorySupported,
    clearDeliveredDiffComments,
    sendDiffNotesToNewAgent,
    handleCreateTerminal,
    setCreateError,
    setShowQuickCommands,
    quickCommandsSupported,
    showToast
  } = scope
  const agentStatusRow = (errorHint: string): ActionSheetAction | null =>
    createTabAgentLoadState === 'loading'
      ? {
          id: 'detectingAgents',
          label: t('session.usePanelRouteActions.detectingAgents', 'Detecting Agents'),
          icon: Bot,
          disabled: true,
          loading: true,
          onPress: () => {}
        }
      : createTabAgentOptions.length > 0
        ? null
        : createTabAgentLoadState === 'loaded'
          ? {
              id: 'noEnabledAgents',
              label: t('session.usePanelRouteActions.noEnabledAgents', 'No Enabled Agents'),
              icon: Bot,
              disabled: true,
              onPress: () => {}
            }
          : createTabAgentLoadState === 'other-runtime'
            ? {
                id: 'otherServerAgents',
                label: t(
                  'session.usePanelRouteActions.otherServerAgents',
                  'Agents on Another Server'
                ),
                hint: t('session.usePanelRouteActions.pairServerHint', 'Pair that server directly'),
                icon: Bot,
                disabled: true,
                onPress: () => {}
              }
            : createTabAgentLoadState === 'error'
              ? {
                  id: 'presetsUnavailable',
                  label: t(
                    'session.usePanelRouteActions.presetsUnavailable',
                    'Agent Presets Unavailable'
                  ),
                  hint: errorHint,
                  icon: Bot,
                  disabled: true,
                  onPress: () => {}
                }
              : null
  const createTabAgentStatusRow = agentStatusRow(
    t('session.usePanelRouteActions.checkHostHint', 'Check the host connection')
  )
  const sendDiffNotesStatusRow = agentStatusRow(
    t('session.usePanelRouteActions.copyNotesHint', 'Copy notes instead')
  )
  const sendDiffNotesAgentActions: ActionSheetAction[] =
    pendingDiffNotesDelivery === null
      ? []
      : sendDiffNotesStatusRow
        ? [sendDiffNotesStatusRow]
        : createTabAgentOptions.map((option) => ({
            id: `agent:${option.agent}`,
            label: option.label,
            hint: t('session.usePanelRouteActions.newSessionHint', 'New agent session'),
            icon: Bot,
            onPress: () => {
              const delivery = pendingDiffNotesDelivery
              setPendingDiffNotesDelivery(null)
              if (!delivery) {
                return
              }
              void sendDiffNotesToNewAgent(delivery, async () => {
                await handleCreateTerminal(option.agent, {
                  initialPrompt: delivery.prompt,
                  onPromptSent: () => void clearDeliveredDiffComments(delivery.comments)
                })
              })
            }
          }))

  const handleSessionContentRowLayout = useCallback((event: LayoutChangeEvent) => {
    const width = Math.round(event.nativeEvent.layout.width)
    setSessionContentRowWidth((prev) => (prev === width ? prev : width))
  }, [])

  const handlePanelTap = (tapped: Exclude<ActivePanel, null>) => {
    const action = resolvePanelAction({ canDock: canDockPanel, tapped, current: activePanel })
    if (action.kind === 'dock') {
      setActivePanel(action.next)
      return
    }
    const descriptor = panelRouteDescriptor(action.panel)
    router.push({
      pathname: descriptor.pathname,
      params: {
        hostId,
        worktreeId,
        name: worktreeName || '',
        ...descriptor.params,
        ...workspaceRouteParams(executionHost)
      }
    })
  }

  const openAgentSessionHistory = () => {
    const params = new URLSearchParams({ name: worktreeName || '', origin: 'session' })
    router.push(
      workspaceRouteHref(
        `/h/${hostId}/agent-history/${encodeURIComponent(worktreeId)}?${params.toString()}`,
        executionHost
      )
    )
  }
  const showAgentSessionHistoryAction =
    !isFolderWorkspaceRoute && !isFloatingWorkspaceRoute && agentSessionHistorySupported === true
  const showChecksAction = shouldShowSessionHeaderChecksAction({
    isFolderWorkspaceRoute: isFolderWorkspaceRoute || isFloatingWorkspaceRoute,
    repoContextLoaded: prRepoContextLoaded,
    hostedChecksSupported: prIsGithubRepo
  })
  // A bot's chat always runs on that bot's harness, so New tab starts another chat with it instead of
  // offering the agent/terminal/browser picker.
  const routeBotId = firstParam(useLocalSearchParams<{ botId?: string | string[] }>().botId)
  const routeBotName = useRouteBot()?.name
  const [startingBotChat, setStartingBotChat] = useState(false)
  const handleStartBotChat = async (botId: string) => {
    const { client } = scope
    if (!client || startingBotChat) {
      return
    }
    setStartingBotChat(true)
    try {
      const chat = await startBotChat(client, botId, randomV4Uuid())
      // Select the new thread the way a created tab is adopted; the refresh lists it and subscribes it.
      scope.pendingSelectionRef.current = { kind: 'tab', tabId: chat.tabId }
      scope.activeSessionTabTypeRef.current = 'terminal'
      scope.setActiveSessionTabId(chat.tabId)
      void scope.fetchSessionTabs()
    } catch (error) {
      Alert.alert(
        t('home.bots.startFailed', 'Couldn’t start a chat with {{name}}', {
          name: routeBotName ?? worktreeName ?? ''
        }),
        error instanceof Error ? error.message : undefined
      )
    } finally {
      setStartingBotChat(false)
    }
  }
  const createTabBusy = creating || creatingBrowser || creatingMarkdown || startingBotChat
  const handleOpenNewTab = () => {
    setCreateError('')
    if (routeBotId) {
      void handleStartBotChat(routeBotId)
      return
    }
    setShowCreateTabDrawer(true)
  }
  const handleOpenQuickCommands = () => {
    if (quickCommandsSupported === true) {
      setShowQuickCommands(true)
      return
    }
    showToast(
      quickCommandsSupported === false
        ? t(
            'session.tabStrip.quickCommandsUpdateRequired',
            'Desktop update required for quick commands'
          )
        : t(
            'session.tabStrip.checkingCapabilities',
            'Checking desktop capabilities — try again in a moment'
          ),
      1600
    )
  }
  return {
    createTabAgentStatusRow,
    sendDiffNotesAgentActions,
    handleSessionContentRowLayout,
    handlePanelTap,
    openAgentSessionHistory,
    showAgentSessionHistoryAction,
    showChecksAction,
    createTabBusy,
    handleOpenNewTab,
    handleOpenQuickCommands
  }
}

export type MobileSessionPanelRouteActionsModel = MobileSessionPresentationModel &
  ReturnType<typeof useMobileSessionPanelRouteActions>
