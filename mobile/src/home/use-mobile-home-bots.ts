import { useCallback, useMemo } from 'react'
import { useQueries, useQueryClient, type QueryObserverResult } from '@tanstack/react-query'
import {
  botsListKey,
  botsListQuery,
  type MobileBot,
  type MobileBotsList
} from '../bots/bots-list-query'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/host-list-queries'
import { hostObserverOptions } from '../query/host-query'
import type { MobileHomeData } from './use-mobile-home-data'

const BOTS_POLL_MS = 5_000

export type MobileHomeBotRow = { hostId: string; bot: MobileBot }

/** Conversations first, newest first within each group; read and polled only while `active`. */
export function useMobileHomeBots(data: MobileHomeData, active: boolean) {
  const queryClient = useQueryClient()
  const { allClients, connectedHosts } = data
  const hosts = useMemo(() => {
    const clients = new Map(allClients.map((entry) => [entry.hostId, entry.client]))
    return connectedHosts.flatMap((host) => {
      const client = clients.get(host.id)
      return client ? [{ hostId: host.id, client }] : []
    })
  }, [allClients, connectedHosts])
  const queries = useMemo(
    () =>
      hosts.map((host) => ({
        ...hostObserverOptions(
          botsListQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        ),
        refetchInterval: BOTS_POLL_MS
      })),
    [hosts]
  )
  const combine = useCallback(
    (results: QueryObserverResult<MobileBotsList>[]) => {
      const rows: MobileHomeBotRow[] = hosts.flatMap(({ hostId }, at) =>
        (results[at]?.data?.bots ?? []).map((bot) => ({ hostId, bot }))
      )
      // A newly created bot has a timestamp too, but no message to resume.
      const hasActivity = ({ bot }: MobileHomeBotRow) =>
        Boolean(bot.preview || bot.needsYou || bot.running)
      rows.sort(
        (a, b) =>
          Number(hasActivity(b)) - Number(hasActivity(a)) ||
          Date.parse(b.bot.latestAt) - Date.parse(a.bot.latestAt)
      )
      // New bots go to the first connected desktop.
      const first = hosts[0]
      return {
        rows,
        createTarget: first
          ? { ...first, harnesses: results[0]?.data?.harnesses ?? [] }
          : null,
        loaded: results.some((result) => result.data !== undefined),
        error: results.find((result) => result.error)?.error ?? null
      }
    },
    [hosts]
  )
  const bots = useQueries({ queries, combine, subscribed: active })
  const refresh = useCallback(
    () =>
      Promise.all(
        hosts.map((host) =>
          queryClient.refetchQueries(
            { queryKey: botsListKey(host.hostId), exact: true },
            { throwOnError: false }
          )
        )
      ).then(() => undefined),
    [hosts, queryClient]
  )
  const needsYouCount = useMemo(
    () => bots.rows.filter((row) => row.bot.needsYou !== null).length,
    [bots.rows]
  )
  return { ...bots, needsYouCount, refresh }
}
