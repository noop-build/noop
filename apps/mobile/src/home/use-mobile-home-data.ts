import { useRouter, useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  replaceEqualDeep,
  useQueries,
  useQueryClient,
  type QueryObserverResult
} from '@tanstack/react-query'
import { warmUpWebShell } from '../../modules/orca-mobile-web-shell/src'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/host-list-queries'
import {
  loadMobileOnboardingSteps,
  mobileOnboardingDestination
} from '../onboarding/mobile-onboarding-plan'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../host-catalog/host-catalog-selection'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { hostObserverOptions, type HostQuery } from '../query/host-query'
import { isHostNotConnectedError } from '../query/host-query-errors'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  homeWorktreeCountsQuery,
  type HomeWorktreeCounts
} from '../worktree/home-host-worktree-fetch'
import { homeWorktreeInfo, type HostWorktreeInfo } from '../worktree/home-worktree-info'
import { projectHomeHostConnections } from './home-host-connection-projection'
import { restoreHomeQueries } from './home-query-restore'
import { useMobileHomeHostConnections } from './use-mobile-home-host-connections'

export type MobileHomeData = ReturnType<typeof useMobileHomeData>

// A paired desktop with its client, or none while Home holds no connection to it (disconnected, never opened).
type HomeHost = { hostId: string; client: RpcClient | null }

// Home reads one of each per paired desktop. Reads stay on while a desktop connects: the connected edge
// re-reads them the moment it lands, with no render in between, and a read tried before it is refused at once.
const homeQueryOptions = <TData>(
  query: HostQuery<typeof NO_HOST_LIST_INPUT, TData>,
  host: HomeHost
) => hostObserverOptions(query, host.client, host.hostId, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

const readOf = (result: QueryObserverResult<HomeWorktreeCounts>) => ({
  data: result.data,
  dataUpdatedAt: result.dataUpdatedAt,
  // A read refused because the desktop isn't connected yet says nothing about its list.
  failed: result.isError && !isHostNotConnectedError(result.error)
})

export function useMobileHomeData() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [hostCatalog, setHostCatalog] = useState<HostCatalogEntry[]>([])
  // Until the catalog read lands, an empty list says nothing; a paired user must not see first-run.
  const [hostCatalogLoaded, setHostCatalogLoaded] = useState(false)
  const onboardingCheckedRef = useRef(false)
  // Drives the agent clock and Home's reads; Home stays mounted under other screens.
  const [homeFocused, setHomeFocused] = useState(false)
  const hosts = useMemo(() => selectConnectableHostProfiles(hostCatalog), [hostCatalog])
  const connections = useMobileHomeHostConnections(hosts, hostCatalog)
  const { allClients, hostLastConnected, hostStates } = connections
  // Every paired desktop keeps its last counts and totals on Home, connected or not.
  const homeHosts = useMemo((): HomeHost[] => {
    const clients = new Map(allClients.map((entry) => [entry.hostId, entry.client]))
    return hosts.map((host) => ({ hostId: host.id, client: clients.get(host.id) ?? null }))
  }, [hosts, allClients])
  // A read from before the desktop's latest connect, or from an earlier launch, can't vouch for agents or usage.
  const isLive = useCallback(
    (hostId: string, readAt: number): boolean => {
      const connectedAt = hostLastConnected[hostId]
      return connectedAt != null && readAt >= connectedAt
    },
    [hostLastConnected]
  )

  // Once the first desktop list is up: counts show only after a desktop connects, so the rows never wait
  // for the store, and its keychain read doesn't compete with the list's. Before the queries below, whose
  // observers then join this batched read instead of each reading its own row.
  const storeRestoredRef = useRef(false)
  useEffect(() => {
    if (storeRestoredRef.current || hostCatalog.length === 0) {
      return
    }
    storeRestoredRef.current = true
    void restoreHomeQueries(
      queryClient,
      hostCatalog.map((host) => host.id)
    )
  }, [hostCatalog, queryClient])

  const countsQueries = useMemo(
    () => homeHosts.map((host) => homeQueryOptions(homeWorktreeCountsQuery, host)),
    [homeHosts]
  )
  const combineCounts = useCallback(
    (results: QueryObserverResult<HomeWorktreeCounts>[]): Record<string, HostWorktreeInfo> => {
      const byHost: Record<string, HostWorktreeInfo> = {}
      homeHosts.forEach(({ hostId }, at) => {
        const result = results[at]
        const info = result && homeWorktreeInfo(hostId, readOf(result), isLive)
        if (info) {
          byHost[hostId] = info
        }
      })
      return byHost
    },
    [homeHosts, isLive]
  )
  // A hidden Home reads nothing; coming back reads what went stale meanwhile.
  const worktreeInfo = useQueries({
    queries: countsQueries,
    combine: combineCounts,
    subscribed: homeFocused
  })

  const hasPairedHost = hosts.length > 0
  useEffect(() => {
    if (hasPairedHost) {
      warmUpWebShell()
    }
  }, [hasPairedHost])

  useFocusEffect(
    useCallback(() => {
      let stale = false
      setHomeFocused(true)
      void loadHostCatalog()
        // A failed read proves nothing about the desktops; keep the ones already shown.
        .catch((): HostCatalogEntry[] | null => null)
        .then(async (catalog) => {
          if (stale) {
            return
          }
          setHostCatalogLoaded(true)
          if (!catalog) {
            return
          }
          // An unchanged list keeps its identity, so focusing Home again redraws nothing.
          setHostCatalog((previous) => replaceEqualDeep(previous, catalog))
          if (catalog.length === 0 || onboardingCheckedRef.current) {
            return
          }
          onboardingCheckedRef.current = true
          const steps = await loadMobileOnboardingSteps()
          if (!stale && steps.length > 0) {
            router.replace(mobileOnboardingDestination(steps))
          }
        })
      return () => {
        stale = true
        setHomeFocused(false)
      }
    }, [router])
  )

  const sortedHosts = useMemo(() => sortHostsByLastConnected(hosts), [hosts])
  const sortedHostCatalog = useMemo(() => sortHostsByLastConnected(hostCatalog), [hostCatalog])
  const connectedHosts = useMemo(
    () => sortedHosts.filter((host) => hostStates[host.id] === 'connected'),
    [sortedHosts, hostStates]
  )
  const hostConnections = useMemo(() => projectHomeHostConnections(allClients), [allClients])

  return {
    ...connections,
    connectedHosts,
    homeFocused,
    hostCatalog,
    hostCatalogLoaded,
    hostConnections,
    router,
    setHostCatalog,
    sortedHostCatalog,
    sortedHosts,
    worktreeInfo
  }
}
