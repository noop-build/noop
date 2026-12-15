import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Per-session NOOP_ORCHESTRATION_HANDLE for OpenCode. One `opencode acp`
 * process serves every session of a driver, so the handle cannot live in the
 * process env. Instead the driver ships this OpenCode plugin: its `shell.env`
 * hook runs for every shell tool call with the calling OpenCode `sessionID`
 * and looks the handle up in a map file the driver keeps
 * (`NOOP_ORCHESTRATION_HANDLE_MAP`, native session id -> handle). Sessions
 * the driver did not bind (OpenCode subagents) get no handle. Bound sessions
 * also get OPENCODE_SESSION_ID, the noop-orch main-agent guard's proof.
 */
const PLUGIN_SOURCE = `import { readFileSync } from 'node:fs'

export default async () => ({
  'shell.env': async (input, output) => {
    const file = process.env.NOOP_ORCHESTRATION_HANDLE_MAP
    if (!file || !input.sessionID) return
    let handles
    try {
      handles = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return
    }
    const handle = handles[input.sessionID]
    if (typeof handle !== 'string') return
    output.env.NOOP_ORCHESTRATION_HANDLE = handle
    output.env.OPENCODE_SESSION_ID = input.sessionID
  },
})
`

export function writeOrchestrationHandlePlugin(file: string) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, PLUGIN_SOURCE, { encoding: 'utf8', mode: 0o600 })
}

/** Replaces the map atomically, so the plugin never reads a half-written file. */
export function writeOrchestrationHandleMap(
  file: string,
  nativeToNoopSession: ReadonlyMap<string, string>
) {
  const handles = Object.fromEntries(
    [...nativeToNoopSession].map(([native, sessionId]) => [native, `thread:${sessionId}`])
  )
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp`
  writeFileSync(temp, JSON.stringify(handles), { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, file)
}
