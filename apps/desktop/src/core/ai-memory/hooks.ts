import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AgentHook } from '../../shared/agent-hooks'
import { AI_MEMORY_DEFAULT_SERVER_URL, aiMemorySkillPaths, runAiMemoryProcess, type AiMemoryRunner } from './cli'

/**
 * ai-memory's native hooks, as `ai-memory setup --agent codex|claude-code`
 * writes them into `hooks.json` / `settings.json` (captured from setup on
 * macOS). Noop never writes them there: it hands them to each harness at
 * launch, Codex as `-c hooks.<Event>=...` and Claude as flag settings. The
 * hook reads a bot's ai-memory env (bot-env.ts) from the harness process;
 * `--data-dir` keeps the data in the one store Noop's server uses.
 */

export type AiMemoryHookAgent = 'codex' | 'claude-code'

type HookHandler = { type: 'command'; command: string; timeout?: number }
export type AiMemoryHooks = Record<string, Array<{ matcher: string; hooks: HookHandler[] }>>

/** Harness event → ai-memory `--event`, in setup's order. */
const EVENTS: Record<AiMemoryHookAgent, ReadonlyArray<readonly [string, string, number?]>> = {
  codex: [
    ['SessionStart', 'session-start'],
    ['UserPromptSubmit', 'user-prompt-submit'],
    ['PreToolUse', 'pre-tool-use'],
    ['PostToolUse', 'post-tool-use'],
    ['PreCompact', 'pre-compact'],
    ['Stop', 'stop'],
    ['Interrupt', 'stop'],
    ['SessionEnd', 'session-end'],
  ],
  'claude-code': [
    ['SessionStart', 'session-start'],
    ['UserPromptSubmit', 'user-prompt-submit'],
    ['PreToolUse', 'pre-tool-use'],
    ['PostToolUse', 'post-tool-use'],
    ['PostToolUseFailure', 'post-tool-use'],
    ['PreCompact', 'pre-compact'],
    ['Stop', 'stop'],
    ['StopFailure', 'stop'],
    ['SessionEnd', 'session-end', 15],
    ['SubagentStart', 'subagent-start'],
    ['SubagentStop', 'subagent-stop'],
  ],
}

/** ai-memory's default data directory, `$HOME`-relative as setup writes it. */
function dataDir(platform: NodeJS.Platform) {
  return platform === 'darwin'
    ? '$HOME/Library/Application Support/ai-memory'
    : '$HOME/.local/share/ai-memory'
}

function posixSingleQuote(value: string) {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

function launchHooks(
  agent: AiMemoryHookAgent,
  commands: readonly AgentHook[],
  binary: string | undefined,
  platform: NodeJS.Platform,
  rtk: boolean
): AiMemoryHooks {
  const hooks: AiMemoryHooks = {}
  if (binary) {
    for (const [event, aiMemoryEvent, timeout] of EVENTS[agent]) {
      const command = `${posixSingleQuote(binary)} --data-dir "${dataDir(platform)}" hook --event ${aiMemoryEvent} --agent ${agent} --server-url ${AI_MEMORY_DEFAULT_SERVER_URL}`
      hooks[event] = [{ matcher: '', hooks: [{ type: 'command', command, ...(timeout ? { timeout } : {}) }] }]
    }
  }
  // Merge before serialization. A second Codex -c for the same event would replace the first.
  for (const { event, command } of commands) {
    const groups = hooks[event] ??= []
    groups.push({ matcher: '', hooks: [{ type: 'command', command }] })
  }
  if (rtk) {
    const groups = hooks.PreToolUse ??= []
    const command = agent === 'codex' ? 'rtk hook codex' : 'rtk hook claude'
    groups.push({ matcher: 'Bash', hooks: [{ type: 'command', command }] })
  }
  return hooks
}

/** Tools setup marks `approval_mode = "prompt"` in Codex's `mcp_servers.ai-memory`; the rest are approved. */
const CODEX_PROMPTED_TOOLS = [
  'memory_delete_page',
  'memory_feedback',
  'memory_forget_sweep',
  'memory_handoff_accept',
  'memory_handoff_cancel',
  'memory_message_cancel',
  'memory_message_pop',
  'memory_patch_page',
  'memory_restore_page',
  'memory_write_pages_batch',
]

/** The env var Codex's ai-memory MCP entry reads its bearer from (`bearer_token_env_var`). */
export const AI_MEMORY_AUTH_TOKEN_ENV = 'AI_MEMORY_AUTH_TOKEN'

/**
 * Codex `-c` values: one `hooks.<Event>=<TOML inline array>` per event, then
 * the `mcp_servers.ai-memory` entry setup writes into config.toml, field by field.
 */
export function codexLaunchOverrides(commands: readonly AgentHook[], binary?: string, platform = process.platform, rtk = false) {
  const hooks = Object.entries(launchHooks('codex', commands, binary, platform, rtk)).map(
    ([event, groups]) => `hooks.${event}=${toml(groups)}`
  )
  if (!binary) return hooks
  const mcp = 'mcp_servers.ai-memory'
  return [
    ...hooks,
    `${mcp}.url=${toml(`${AI_MEMORY_DEFAULT_SERVER_URL}/mcp`)}`,
    `${mcp}.default_tools_approval_mode=${toml('approve')}`,
    `${mcp}.bearer_token_env_var=${toml(AI_MEMORY_AUTH_TOKEN_ENV)}`,
    ...CODEX_PROMPTED_TOOLS.map((tool) => `${mcp}.tools.${tool}.approval_mode=${toml('prompt')}`),
  ]
}

/** Claude flag settings carrying the hooks. */
export function claudeLaunchSettings(commands: readonly AgentHook[], binary?: string, platform = process.platform, rtk = false) {
  return { hooks: launchHooks('claude-code', commands, binary, platform, rtk) }
}

/** The MCP server setup registers in Claude's `.claude.json`: the stdio bridge to Noop's server. */
export function aiMemoryClaudeMcpServers(binary: string) {
  return {
    'ai-memory': {
      type: 'stdio' as const,
      command: binary,
      args: ['mcp-bridge', '--server-url', `${AI_MEMORY_DEFAULT_SERVER_URL}/mcp`],
    },
  }
}

/** ai-memory's default data directory as an absolute path (its root bearer is `auth-tokens/default` there). */
export function aiMemoryDataDir(homeDir: string, platform: NodeJS.Platform = process.platform) {
  return dataDir(platform).replace('$HOME', homeDir)
}

/** Cursor event → ai-memory `--event`, as `setup --agent cursor` writes `~/.cursor/hooks.json` (no `--data-dir`). */
const CURSOR_EVENTS: ReadonlyArray<readonly [string, string]> = [
  ['sessionStart', 'session-start'],
  ['sessionEnd', 'session-end'],
  ['beforeSubmitPrompt', 'user-prompt-submit'],
  ['preToolUse', 'pre-tool-use'],
  ['postToolUse', 'post-tool-use'],
  ['postToolUseFailure', 'post-tool-use'],
  ['preCompact', 'pre-compact'],
  ['stop', 'stop'],
]

/** The `hooks.json` setup writes for the Cursor Agent CLI. */
export function aiMemoryCursorHooks(binary: string) {
  return {
    version: 1,
    hooks: Object.fromEntries(
      CURSOR_EVENTS.map(([event, aiMemoryEvent]) => [
        event,
        [
          {
            type: 'command',
            command: `${posixSingleQuote(binary)} hook --event ${aiMemoryEvent} --agent cursor --server-url ${AI_MEMORY_DEFAULT_SERVER_URL}`,
            matcher: '',
          },
        ],
      ])
    ),
  }
}

/** The `mcp.json` setup writes for the Cursor Agent CLI. */
export function aiMemoryCursorMcpServers(binary: string) {
  return {
    mcpServers: {
      'ai-memory': {
        type: 'stdio',
        command: binary,
        args: ['mcp-bridge', '--no-session-id', '--server-url', `${AI_MEMORY_DEFAULT_SERVER_URL}/mcp`],
      },
    },
  }
}

/**
 * A Noop-owned Cursor plugin carrying what `setup --agent cursor` writes into
 * `~/.cursor` (hooks.json, mcp.json) and `~/.agents/skills`, loaded with
 * `cursor-agent --plugin-dir`. Layout per cursor-agent's plugin loader:
 * `.cursor-plugin/plugin.json`, `hooks/hooks.json`, `.mcp.json`, `skills/`.
 * Rebuilt from scratch each time; `skillsDir` must already hold the
 * installed skills (installAiMemorySkills).
 */
export async function writeAiMemoryCursorPlugin(binary: string, skillsDir: string, pluginDir: string) {
  await rm(pluginDir, { recursive: true, force: true })
  await writeCursorHookPlugin(pluginDir, 'ai-memory', aiMemoryCursorHooks(binary))
  await writeFile(path.join(pluginDir, '.mcp.json'), JSON.stringify(aiMemoryCursorMcpServers(binary), null, 2) + '\n')
  await cp(aiMemorySkillPaths(skillsDir).codexSkillsRoot, path.join(pluginDir, 'skills'), { recursive: true })
}

export async function writeCursorHookPlugin(pluginDir: string, name: string, config: { version: number; hooks: object }) {
  await mkdir(path.join(pluginDir, '.cursor-plugin'), { recursive: true, mode: 0o700 })
  await mkdir(path.join(pluginDir, 'hooks'), { recursive: true, mode: 0o700 })
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
  await writeFile(path.join(pluginDir, '.cursor-plugin', 'plugin.json'), json({ name, version: '1.0.0' }))
  await writeFile(path.join(pluginDir, 'hooks', 'hooks.json'), json(config))
}

/**
 * ai-memory's generated TypeScript integration for OpenCode or Pi, as
 * `setup --agent opencode|pi` would install it into `~/.config/opencode/plugins`
 * or `~/.pi/agent/extensions`, rendered by ai-memory itself into a Noop-owned
 * file (`install-hooks --apply --config-file`). The old file is removed first
 * so no `.bak-<ts>` backup is left. For OpenCode, ai-memory picks the plugin
 * contract from `opencode --version`, so the OpenCode binary's directory goes
 * first on PATH.
 */
export async function writeAiMemoryGeneratedPlugin(input: {
  binary: string
  agent: 'opencode' | 'pi'
  file: string
  openCodeBinary?: string
  run?: AiMemoryRunner
}) {
  await rm(input.file, { force: true })
  const env = input.openCodeBinary
    ? { ...process.env, PATH: [path.dirname(input.openCodeBinary), process.env.PATH].filter(Boolean).join(path.delimiter) }
    : process.env
  const args = ['install-hooks', '--agent', input.agent, '--apply', '--server-url', AI_MEMORY_DEFAULT_SERVER_URL, '--config-file', input.file]
  await (input.run ?? runAiMemoryProcess)(input.binary, args, env)
}

/**
 * Noop's OpenCode config layer while memory is on, merged into
 * OPENCODE_CONFIG_CONTENT: the generated plugin, the MCP entry
 * `install-mcp --client opencode` writes into `opencode.json` (the stdio
 * bridge), and the skills `install-skills` puts in `~/.agents/skills`.
 */
export function aiMemoryOpenCodeConfigOverlay(input: { binary: string; pluginFile: string; skillsDir: string }) {
  return {
    plugin: [pathToFileURL(input.pluginFile).href],
    mcp: {
      'ai-memory': {
        type: 'local',
        command: [input.binary, 'mcp-bridge', '--no-session-id', '--server-url', `${AI_MEMORY_DEFAULT_SERVER_URL}/mcp`],
        enabled: true,
      },
    },
    skills: { paths: [aiMemorySkillPaths(input.skillsDir).codexSkillsRoot] },
  }
}

/** Noop's Pi overlay while memory is on: the generated extension (lifecycle capture and MCP bridge) and the skills. */
export function aiMemoryPiOverlay(input: { extensionFile: string; skillsDir: string }) {
  return { extensions: [input.extensionFile], skills: [aiMemorySkillPaths(input.skillsDir).codexSkillsRoot] }
}

/** TOML inline value for strings, numbers, arrays and tables (JSON string escapes are valid TOML basic strings). */
function toml(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(toml).join(', ')}]`
  if (value && typeof value === 'object') {
    return `{ ${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)} = ${toml(item)}`).join(', ')} }`
  }
  return JSON.stringify(value)
}
