import { useQuery } from '@tanstack/react-query'
import { useLocalSearchParams } from 'expo-router'
import { botsListQuery, type MobileBot } from './bots-list-query'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/host-list-queries'
import { firstParam } from '../navigation/route-param-reader'
import { hostObserverOptions } from '../query/host-query'

/** The bot whose chat this session route is (opened from All Bots), from that list's cached
 *  read, which this observer keeps alive; undefined for any other session. */
export function useRouteBot(): MobileBot | undefined {
  const params = useLocalSearchParams<{ hostId?: string | string[]; botId?: string | string[] }>()
  const hostId = firstParam(params.hostId)
  const botId = firstParam(params.botId)
  const cachedBots = useQuery(
    hostObserverOptions(botsListQuery, null, hostId, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
  ).data
  return botId ? cachedBots?.bots.find((candidate) => candidate.botId === botId) : undefined
}

/** True on a bot's chat route even before (or without) the bot list being loaded, e.g. offline. */
export function useIsBotRoute(): boolean {
  return Boolean(firstParam(useLocalSearchParams<{ botId?: string | string[] }>().botId))
}
