import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * Where the user's own OpenCode keeps provider logins and global config. The
 * driver gives OpenCode an isolated data home (sessions, Noop's Copilot login),
 * so the user's logins are read from the host environment and merged in. The
 * config home is not isolated: OpenCode reads the user's global config itself.
 */
export function userOpenCodePaths(environment: NodeJS.ProcessEnv = process.env) {
  const dataHome =
    environment.XDG_DATA_HOME?.trim() || path.join(os.homedir(), '.local', 'share')
  const configHome =
    environment.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config')
  return {
    auth: path.join(dataHome, 'opencode', 'auth.json'),
    configs: ['config.json', 'opencode.json', 'opencode.jsonc'].map((name) =>
      path.join(configHome, 'opencode', name)
    ),
  }
}

/**
 * The isolated `auth.json`: every provider login from the user's own OpenCode,
 * with the Copilot login Noop holds (if any) on top. Removed when there is none.
 */
export async function writeIsolatedOpenCodeAuth(input: {
  dataHome: string
  copilotToken?: string
  environment?: NodeJS.ProcessEnv
}) {
  const authPath = path.join(input.dataHome, 'opencode', 'auth.json')
  const userAuth = await readJsonRecord(userOpenCodePaths(input.environment).auth)
  const token = input.copilotToken?.trim()
  const merged = {
    ...userAuth,
    ...(token
      ? { 'github-copilot': { type: 'oauth', refresh: token, access: '', expires: 0 } }
      : {}),
  }
  if (Object.keys(merged).length === 0) {
    await rm(authPath, { force: true })
    return
  }
  const content = `${JSON.stringify(merged, null, 2)}\n`
  // Unchanged content is not rewritten, so the file's mtime only moves on a real change.
  if ((await readFile(authPath, 'utf8').catch(() => null)) === content) return
  await mkdir(path.dirname(authPath), { recursive: true, mode: 0o700 })
  await writeFile(authPath, content, { encoding: 'utf8', mode: 0o600 })
}

/**
 * The env OpenCode runs with under Noop, shared by the driver and the model
 * lister so both see the same providers. The user's own OpenCode setup applies
 * as-is: their global config (XDG_CONFIG_HOME is left alone), OPENCODE_CONFIG,
 * project config from the cwd, and provider keys in the env. Only the data
 * home is Noop's. OPENCODE_CONFIG_CONTENT, which OpenCode merges over all of
 * those, carries only what Noop must control: full access with no approval
 * prompts (Noop bots have no workspace boundary) and no session sharing, plus
 * the model when Noop picked one. With no model, OpenCode picks its own.
 * `configOverlay` (ai-memory's plugin, MCP server and skills while memory is
 * on) joins that layer; OpenCode appends its `plugin` entries to the user's.
 * `extra` is added last (a bot's ai-memory env).
 */
export function openCodeEnvironment(
  environment: NodeJS.ProcessEnv,
  input: {
    dataHome: string
    model?: string
    configOverlay?: Record<string, unknown>
    extra?: Record<string, string>
  }
): NodeJS.ProcessEnv {
  const safe = Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) =>
        !name.startsWith('NOOP_RUNTIME_') &&
        !name.startsWith('NOOP_OPENCODE_') &&
        name !== 'COPILOT_GITHUB_TOKEN' &&
        name !== 'OPENCODE_DB' &&
        name !== 'OPENCODE_CONFIG_CONTENT'
    )
  )
  return {
    ...safe,
    XDG_DATA_HOME: input.dataHome,
    OPENCODE_CLIENT: 'noop',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_TERMINAL_TITLE: 'true',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...input.configOverlay,
      ...(input.model ? { model: input.model } : {}),
      share: 'disabled',
      // This layer loads last, so it overrides the default asks (e.g. `.env`
      // reads); shipped agents' own rules still apply.
      permission: { '*': 'allow' },
    }),
    ...input.extra,
  }
}

async function readJsonRecord(file: string): Promise<Record<string, unknown>> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
