/**
 * Test fixture: a fake thread that runs on Codex and whose active turn has the
 * caller's noop-orch command in flight, and the matching native env the
 * `noop-orch` shim forwards. Lets CLI tests run mutating commands as a
 * chat's main agent through the real shim + bridge.
 */
export function codexMainAgentThread(threadId: string, busy: boolean) {
  return {
    driverId: 'codex',
    nativeSessionId: `codex-${threadId}`,
    activeTurnId: busy ? `turn-${threadId}` : null,
    inFlightCommands: busy ? [{ itemId: `call-${threadId}`, command: 'noop-orch' }] : [],
  }
}

const NATIVE_ENV_KEYS = [
  'CODEX_THREAD_ID',
  'CODEX_TOOL_CALL_ID',
  'CODEX_SESSION_ID',
  'NOOP_ORCH_CALL',
  'CURSOR_CONVERSATION_ID',
  'CURSOR_REQUEST_ID',
  'PI_SESSION_ID',
]

/** The env a Codex main agent's command gets for `handle`; clears native ids inherited from the test runner. */
export function codexMainAgentEnv(env: NodeJS.ProcessEnv, handle: string | null): NodeJS.ProcessEnv {
  const next = { ...env }
  for (const key of NATIVE_ENV_KEYS) delete next[key]
  if (handle?.startsWith('thread:')) {
    const threadId = handle.slice('thread:'.length)
    next.CODEX_THREAD_ID = `codex-${threadId}`
    next.CODEX_TOOL_CALL_ID = `call-${threadId}`
  }
  return next
}
