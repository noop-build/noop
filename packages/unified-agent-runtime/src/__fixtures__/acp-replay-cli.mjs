#!/usr/bin/env node
// Fake ACP agent: replays the recording named by ACP_REPLAY_RECORDING over stdio.
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

if (process.argv.includes('--version')) {
  console.log('Replay CLI 9.9.9')
  process.exit(0)
}
const recorded = readFileSync(process.env.ACP_REPLAY_RECORDING, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const requestIds = new Map(
  recorded
    .filter((row) => row.direction === 'out' && row.message.method)
    .map((row) => [row.message.method, row.message.id])
)
const promptStart = recorded.findIndex(
  (row) => row.direction === 'out' && row.message.method === 'session/prompt'
)
const resultOf = (method) =>
  recorded.find(
    (row) =>
      row.direction === 'in' &&
      row.message.method === undefined &&
      row.message.id === requestIds.get(method)
  )?.message.result ?? {} // unrecorded methods (e.g. session/load) get an empty result

const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const replies = new Map()

async function replayPrompt(id) {
  for (const row of recorded.slice(promptStart + 1)) {
    if (row.direction !== 'in') continue
    const message = row.message
    if (message.method === undefined) {
      send({ jsonrpc: '2.0', id, result: message.result })
    } else if (message.id === undefined) {
      send(message)
    } else {
      // Agent-to-client request: wait for the client's answer before going on.
      const answered = new Promise((resolve) => replies.set(message.id, resolve))
      send(message)
      await answered
    }
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  // Lets a test assert what the client sent, including its answers to agent requests.
  if (process.env.ACP_REPLAY_CLIENT_LOG) appendFileSync(process.env.ACP_REPLAY_CLIENT_LOG, line + '\n')
  const message = JSON.parse(line)
  if (message.method === undefined) {
    replies.get(message.id)?.()
  } else if (message.method === 'session/prompt') {
    void replayPrompt(message.id)
  } else if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, result: resultOf(message.method) })
  }
})
