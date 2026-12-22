import * as z from 'zod'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/host-list-queries'
import { defineHostQuery } from '../query/host-query'
import { hostQueryKey } from '../query/host-query-key'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'

const botChatSchema = z.object({ worktreeId: z.string(), tabId: z.string() })

const mobileBotSchema = z.object({
  botId: z.string(),
  name: z.string(),
  harness: z.string(),
  palette: z.string(),
  latestAt: z.string(),
  preview: z.string(),
  needsYou: z.string().nullable(),
  running: z.boolean(),
  unread: z.boolean(),
  chat: botChatSchema.nullable()
})

const botHarnessSchema = z.object({ id: z.string(), label: z.string() })

const botsListSchema = z.object({
  bots: z.array(mobileBotSchema),
  /** The harnesses a new bot can run on there: the agents detected on that desktop. */
  harnesses: z.array(botHarnessSchema)
})

export type MobileBot = z.infer<typeof mobileBotSchema>
export type MobileBotHarness = z.infer<typeof botHarnessSchema>
export type MobileBotsList = z.infer<typeof botsListSchema>
export type MobileBotChat = z.infer<typeof botChatSchema>

function readResult<T>(response: RpcResponse, schema: z.ZodType<T>): T {
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return schema.parse(response.result)
}

/** The desktop's bots, newest first; the method is outside the typed RPC catalog, so the reply is parsed here. */
export const botsListQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, MobileBotsList>({
  family: 'bots.list',
  fetch: async (client) => readResult(await client.sendRequest('bots.list', {}), botsListSchema),
  staleTime: 0
})

export const botsListKey = (hostId: string) =>
  hostQueryKey(hostId, botsListQuery.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

export async function startBotChat(
  client: RpcClient,
  botId: string,
  clientMutationId: string
): Promise<MobileBotChat> {
  return readResult(
    await client.sendRequest('bots.startChat', { botId, clientMutationId }),
    botChatSchema
  )
}

/** Tells the desktop the phone showed this bot chat, so it counts as viewed there too. */
export async function markBotChatViewed(client: RpcClient, threadId: string): Promise<void> {
  readResult(await client.sendRequest('bots.markChatViewed', { threadId }), z.object({}))
}

/** Creates a bot on the desktop with its default model and account; returns the new bot's id and its name (the desktop
 *  names a bot created without one). */
export async function createBot(
  client: RpcClient,
  input: { name: string; harness: string },
  clientMutationId: string
): Promise<{ botId: string; name: string }> {
  return readResult(
    await client.sendRequest('bots.create', { ...input, clientMutationId }),
    z.object({ botId: z.string(), name: z.string() })
  )
}
