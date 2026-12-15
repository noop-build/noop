import { lstatSync, mkdirSync, readlinkSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// The env each driver runs its agent CLI with, shared with the Desktop model
// listers so a model list matches what a turn can run. Node-only, no SDKs.
export {
  openCodeEnvironment,
  userOpenCodePaths,
  writeIsolatedOpenCodeAuth,
} from '@noop-build/opencode-agent-driver/environment'

// Only setup is shared. A harness owns everything else under its Noop home.
function linkSetup(home: string, source: string, names: string[]) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  if (path.resolve(source) === path.resolve(home)) return
  for (const name of names) {
    const target = path.resolve(source, name)
    const link = path.join(home, name)
    const current = lstatSync(link, { throwIfNoEntry: false })
    if (current?.isSymbolicLink()) {
      if (readlinkSync(link) === target) continue
      unlinkSync(link)
    } else if (current) {
      continue
    }
    const entry = statSync(target, { throwIfNoEntry: false })
    if (entry) symlinkSync(target, link, entry.isDirectory() ? 'dir' : 'file')
  }
}

export function localClaudeHome(home: string, source: string): string {
  linkSetup(home, process.env.CLAUDE_CONFIG_DIR || source, [
    'settings.json', 'CLAUDE.md', 'agents', 'commands', 'skills', 'rules', 'plugins', 'hooks',
  ])
  return home
}

export function cliStorageEnvironment(
  stateDirectory: string,
  driverId: string,
  accountRef?: string,
): Record<string, string> {
  const home = path.join(
    stateDirectory,
    'harnesses',
    encodeURIComponent(driverId),
    accountRef ? encodeURIComponent(accountRef) : 'local'
  )
  const user = os.homedir()
  const env = process.env
  switch (driverId) {
    case 'cursor': {
      const source = env.CURSOR_CONFIG_DIR || (env.XDG_CONFIG_HOME
        ? path.join(env.XDG_CONFIG_HOME, 'cursor') : path.join(user, '.cursor'))
      linkSetup(home, source, ['cli-config.json', 'mcp.json', 'hooks.json', 'rules', 'skills', 'agents', 'plugins'])
      return { CURSOR_CONFIG_DIR: home, CURSOR_DATA_DIR: home, CURSOR_AGENT_STORE_DIR: path.join(home, 'store') }
    }
    case 'copilot':
      linkSetup(home, env.COPILOT_HOME || path.join(user, '.copilot'), [
        ...(!accountRef ? ['config.json', 'providers.json'] : []),
        'settings.json', 'mcp-config.json', 'skills', 'hooks', 'instructions',
      ])
      return { COPILOT_HOME: home }
    case 'grok':
      linkSetup(home, env.GROK_HOME || path.join(user, '.grok'), [
        'auth.json', 'config.toml', 'skills', 'rules', 'AGENTS.md',
      ])
      return { GROK_HOME: home }
    case 'gemini':
    case 'qwen-code': {
      const dir = driverId === 'gemini' ? '.gemini' : '.qwen'
      const source = driverId === 'gemini' ? env.GEMINI_CLI_HOME : env.QWEN_CODE_HOME
      linkSetup(path.join(home, dir), path.join(source || user, dir), [
        'settings.json', 'oauth_creds.json', 'google_accounts.json', '.env', 'skills', 'GEMINI.md', 'QWEN.md',
      ])
      return driverId === 'gemini'
        ? { GEMINI_CLI_HOME: home }
        : { HOME: home, USERPROFILE: home, QWEN_CODE_HOME: home }
    }
    case 'aider':
      mkdirSync(home, { recursive: true, mode: 0o700 })
      return {
        AIDER_CHAT_HISTORY_FILE: path.join(home, 'chat.history.md'),
        AIDER_INPUT_HISTORY_FILE: path.join(home, 'input.history'),
      }
    default:
      // CLIs without a dedicated session root normally use HOME or XDG.
      mkdirSync(home, { recursive: true, mode: 0o700 })
      return {
        HOME: home, USERPROFILE: home,
        XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
        XDG_STATE_HOME: path.join(home, '.local', 'state'), XDG_CACHE_HOME: path.join(home, '.cache'),
        APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      }
  }
}

/**
 * Host variables Copilot prefers over the signed-in account without saying so;
 * the provider variables would silently redirect a lane to another provider.
 */
export const COPILOT_SCRUBBED_ENVIRONMENT = [
  'COPILOT_GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'COPILOT_PROVIDER_BASE_URL',
  'COPILOT_PROVIDER_TYPE',
  'COPILOT_PROVIDER_API_KEY',
  'COPILOT_PROVIDER_MODEL_ID',
  'COPILOT_MODEL',
] as const

export const COPILOT_ACP_ARGS = ['--acp', '--stdio', '--sync-session=off'] as const

/** `hermes acp`, or no arguments for the dedicated `hermes-acp` entry point. */
export function hermesAcpArgs(binaryPath: string): string[] {
  const base = path.basename(binaryPath).toLowerCase()
  return base === 'hermes-acp' || base === 'hermes-acp.exe' || base === 'hermes-acp.cmd'
    ? []
    : ['acp']
}

export type HermesEnvironmentConfig = {
  /** Parent of the managed Hermes home. */
  home: string
  copilotToken?: string
  /** Model ref as configured on the driver (`copilot:id`, `provider:id`, ...). */
  model?: string
}

/**
 * Variables the Hermes ACP process gets on top of the host env.
 *
 * Hermes keeps its own provider when the user's Hermes home is set up: then
 * Noop links its setup into a separate home without provider overrides (Hermes loads
 * `$HERMES_HOME/.env` itself, so `model.key_env` resolves there, and its
 * config beats HERMES_INFERENCE_PROVIDER anyway). Model selection then goes
 * through ACP `session/set_model`. Noop's Copilot login drives Hermes only when
 * the user's Hermes has no setup, or when a `copilot:` model is chosen explicitly.
 */
export async function hermesSpawnEnvironment(
  config: HermesEnvironmentConfig,
  workspaceKey: string
): Promise<Record<string, string>> {
  const copilotToken = (await hermesRoutesToCopilot(config)) ? config.copilotToken : undefined
  const rawModel =
    copilotToken && config.model ? stripHermesProviderPrefix(config.model) : undefined
  return {
    HERMES_HOME: await prepareHermesHome(config.home, copilotToken, rawModel),
    TERMINAL_CWD: workspaceKey,
    ...(copilotToken
      ? {
          COPILOT_GITHUB_TOKEN: copilotToken,
          HERMES_INFERENCE_PROVIDER: 'copilot',
          ...(rawModel ? { HERMES_INFERENCE_MODEL: rawModel } : {}),
        }
      : {}),
    PYTHONUNBUFFERED: '1',
  }
}

/** Whether a Hermes driver with this config runs on Noop's Copilot login instead of the user's Hermes setup. */
export async function hermesRoutesToCopilot(config: {
  copilotToken?: string
  model?: string
}): Promise<boolean> {
  if (!config.copilotToken) return false
  if (config.model && isExplicitHermesProviderRef(config.model)) return false
  if (config.model && isHermesCopilotModelRef(config.model)) return true
  return !(await hasUsableUserHermesSetup(userHermesHomePath()))
}

/** Canonical `hermes/hermes/<native>`: the user picked Hermes' own provider, never the Copilot login. */
export function isExplicitHermesProviderRef(modelRef: string): boolean {
  return modelRef.trim().startsWith('hermes/hermes/')
}

/** `copilot:id`, `copilot/id`, `github-copilot/id`, optionally under `hermes/`. */
export function isHermesCopilotModelRef(modelRef: string): boolean {
  if (isExplicitHermesProviderRef(modelRef)) return false
  const cleaned = stripHermesPrefix(modelRef)
  return /^(copilot[:/]|github-copilot\/)/.test(cleaned)
}

function userHermesHomePath(): string {
  return process.env.HERMES_HOME?.trim() || path.join(os.homedir(), '.hermes')
}

/** Keep local provider files separate from Noop's generated Copilot config. */
async function prepareHermesHome(
  home: string,
  copilotToken: string | undefined,
  rawModel: string | undefined
): Promise<string> {
  await mkdir(home, { recursive: true, mode: 0o700 })
  const userHermesHome = userHermesHomePath()
  if (!copilotToken && (await hasUsableUserHermesSetup(userHermesHome))) {
    const local = path.join(home, 'local')
    linkSetup(local, userHermesHome, ['config.yaml', '.env', 'auth.json', 'SOUL.md', 'skills', 'hooks'])
    return local
  }

  const managedHome = path.join(home, 'hermes-home')
  await mkdir(managedHome, { recursive: true, mode: 0o700 })
  if (copilotToken) {
    const configYaml = [
      '# Managed by Noop Desktop for Hermes ACP runtime',
      'model:',
      '  provider: copilot',
      ...(rawModel
        ? [
            `  default: ${rawModel}`,
            `  api_mode: ${isGpt5OrNewerModel(rawModel) ? 'codex_responses' : 'chat_completions'}`,
          ]
        : []),
      '',
    ].join('\n')
    const configPath = path.join(managedHome, 'config.yaml')
    // Unchanged content is not rewritten, so the file's mtime only moves on a real change.
    if ((await readFile(configPath, 'utf8').catch(() => null)) !== configYaml) {
      await writeFile(configPath, configYaml, { encoding: 'utf8', mode: 0o600 })
    }
  }
  return managedHome
}

async function hasUsableUserHermesSetup(hermesHome: string): Promise<boolean> {
  for (const filename of ['.env', 'auth.json']) {
    try {
      const content = (
        await readFile(path.join(hermesHome, filename), 'utf8')
      ).trim()
      if (content && content !== '{}') return true
    } catch {
      // missing
    }
  }
  try {
    const cfg = await readFile(path.join(hermesHome, 'config.yaml'), 'utf8')
    if (/^\s*model\s*:/m.test(cfg)) return true
  } catch {
    // missing
  }
  return false
}

export function stripHermesProviderPrefix(modelRef: string): string {
  const cleaned = modelRef.trim()
  if (isExplicitHermesProviderRef(cleaned)) return stripHermesPrefix(cleaned)
  if (cleaned.startsWith('github-copilot/')) {
    return cleaned.slice('github-copilot/'.length)
  }
  if (cleaned.startsWith('copilot:')) return cleaned.slice('copilot:'.length)
  if (cleaned.startsWith('copilot/')) return cleaned.slice('copilot/'.length)
  if (cleaned.startsWith('hermes/')) {
    return stripHermesProviderPrefix(stripHermesPrefix(cleaned))
  }
  return cleaned
}

/**
 * Drops a leading `hermes/`, and for the catalog's canonical `hermes/<provider>/<native>`
 * also the provider segment (native ids are `<provider>:<id>`, or bare with provider `hermes`).
 */
export function stripHermesPrefix(modelRef: string): string {
  const cleaned = modelRef.trim()
  if (!cleaned.startsWith('hermes/')) return cleaned
  const rest = cleaned.slice('hermes/'.length)
  const m = /^([^/:]+)\/(.+)$/.exec(rest)
  if (m && (m[1] === 'hermes' || m[2]!.startsWith(`${m[1]}:`))) return m[2]!
  return rest
}

function isGpt5OrNewerModel(modelId: string): boolean {
  const match = /^gpt-(\d+)/i.exec(modelId.trim())
  if (!match) return false
  const major = Number.parseInt(match[1] ?? '0', 10)
  return major >= 5 && !modelId.toLowerCase().startsWith('gpt-5-mini')
}
