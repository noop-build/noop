import { cliStorageEnvironment } from '@noop-build/unified-agent-runtime/harness-environment'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import type {
  LocalRuntimePrimaryDriverConfig,
  LocalRuntimeUniversalDriverConfig,
} from '@noop-build/local-runtime-host' with { 'resolution-mode': 'import' }
import {
  AI_MEMORY_AUTH_TOKEN_ENV,
  AiMemoryServer,
  aiMemoryBinaryPath,
  aiMemoryClaudeMcpServers,
  aiMemoryDataDir,
  aiMemoryDevInstallDir,
  aiMemoryOpenCodeConfigOverlay,
  aiMemoryPiOverlay,
  aiMemoryServerEnv,
  aiMemorySkillPaths,
  aiMemoryStartFailure,
  aiMemoryStartWarning,
  chooseAiMemoryProvider,
  claudeLaunchSettings,
  codexHomeHasAccessToken,
  codexLaunchOverrides,
  installAiMemoryDevBuild,
  installAiMemorySkills,
  runAiMemoryCommands,
  writeAiMemoryCursorPlugin,
  writeAiMemoryGeneratedPlugin,
} from '../core/ai-memory'
import { installFast } from '../core/agentic-fast'
import { writeAgentHookPlugins } from '../core/agent-hook-plugins'
import { writeFileAtomic } from '../core/bots/fs-utils'
import type { NoopHome } from '../core/noop-home'
import { readDesktopOpenCodeCopilotCredential } from '../core/opencode-copilot-credential'
import type { AppServerRuntimeConfig } from './protocol'

const NO_PROVIDER_WARNING =
  'Memory is on but cannot learn yet. Connect a Cursor, Codex, Copilot or OpenCode account so it can review your sessions.'

type PrimaryDriver = LocalRuntimePrimaryDriverConfig
type UniversalDriver = LocalRuntimeUniversalDriverConfig

/**
 * ai-memory in the daemon (docs/design/memory-ai-memory.md): Noop's own
 * server child, and the hooks, MCP entry and skills every harness launch
 * gets while memory is on. Nothing is written into harness config.
 */
export class DaemonAiMemory {
  readonly #home: NoopHome
  readonly #resolveBinary: () => Promise<string>
  readonly #server: AiMemoryServer
  readonly #onWarning: (warning: string | null) => void
  /** The setup (data dir, skills, plugins) done for this binary and OpenCode binary while memory stays on. */
  #prepared: { key: string; binary: Promise<string> } | null = null
  /** Which install of the binary (inode and mtime) the running server was started from. */
  #serverBuild: string | null = null

  constructor(options: {
    home: NoopHome
    onWarning: (warning: string | null) => void
    /** Tests stub the binary and the server. */
    binary?: () => Promise<string>
    server?: AiMemoryServer
  }) {
    this.#home = options.home
    this.#onWarning = options.onWarning
    this.#resolveBinary = options.binary ?? resolveAiMemoryBinary
    this.#server = options.server ?? new AiMemoryServer()
  }

  /**
   * Starts the server (unless another one already answers) after setting up
   * its data dir, skills and plugins. Throws the one-sentence failure the user sees.
   */
  async start(config: AppServerRuntimeConfig | null): Promise<string | null> {
    try {
      const binary = await this.#prepare(config)
      const build = await binaryBuild(binary)
      // The daemon outlives `pnpm dev` restarts (same version), so a rebuilt dev
      // binary only takes effect once the server it started is replaced.
      if (this.#server.running && this.#serverBuild !== build) await this.#server.stop()
      this.#serverBuild = build
      const provider = await providerFor(this.#home, config)
      const outcome = await this.#server.start({
        binary,
        env: {
          ...aiMemoryServerEnv(provider),
          ...(provider?.provider === 'cursor' || provider?.provider === 'copilot'
            ? cliStorageEnvironment(this.#home.runtime.localDesktop.state, provider.provider)
            : {}),
        },
        onExit: (warning) => this.#onWarning(warning),
      })
      const warning = aiMemoryStartWarning(outcome, provider, NO_PROVIDER_WARNING)
      this.#onWarning(warning)
      return warning
    } catch (error) {
      this.#prepared = null
      const failure = aiMemoryStartFailure(error)
      this.#onWarning(failure.message)
      throw failure
    }
  }

  stop() {
    this.#prepared = null
    this.#server.stop()
    this.#onWarning(null)
  }

  /** Built-in and configured hooks still run when ai-memory is off or fails to start. */
  async apply(config: AppServerRuntimeConfig): Promise<AppServerRuntimeConfig> {
    let binary: string | undefined
    if (!config.aiMemoryEnabled) {
      if (this.#prepared || this.#server.running) this.stop()
    } else {
      try {
        await this.start(config)
        binary = await this.#prepare(config)
      } catch (error) {
        console.error('[ai-memory] harnesses start without memory:', error instanceof Error ? error.message : String(error))
      }
    }
    const rtk = prepareRtk(config.environment)
    await installFast(this.#home)
    if (!binary && !rtk && !config.agentHooks?.length && !config.universalDrivers.some((d) => d.driverId === 'cursor')) {
      return config
    }
    return this.#withLaunchLayer(config, binary, rtk)
  }

  async #prepare(config: AppServerRuntimeConfig | null): Promise<string> {
    const openCodeBinary = driverBinary(config, 'opencode')
    // Resolving is cheap (a dev build is copied only when its stamp changed), and a new install redoes the setup.
    const resolved = await this.#resolveBinary()
    const key = `${await binaryBuild(resolved)}|${openCodeBinary ?? ''}`
    if (this.#prepared?.key === key) return await this.#prepared.binary
    const binary = (async () => {
      // `auth enable --no-mcp` keeps (or mints) the root bearer the hooks read
      // from ai-memory's data dir; `--no-mcp` leaves every harness config alone.
      await runAiMemoryCommands(resolved, [
        { args: ['init'], env: {} },
        { args: ['auth', 'enable', '--no-mcp'], env: {} },
      ])
      const home = this.#home
      await installAiMemorySkills(resolved, home.aiMemorySkills)
      await writeAiMemoryCursorPlugin(resolved, home.aiMemorySkills, home.aiMemoryCursorPlugin)
      await writeAiMemoryGeneratedPlugin({ binary: resolved, agent: 'pi', file: home.aiMemoryPiExtension })
      if (openCodeBinary) {
        await writeAiMemoryGeneratedPlugin({
          binary: resolved,
          agent: 'opencode',
          file: home.aiMemoryOpenCodePlugin,
          openCodeBinary,
        })
      }
      return resolved
    })()
    this.#prepared = { key, binary }
    return await binary
  }

  async #withLaunchLayer(config: AppServerRuntimeConfig, binary?: string, rtk?: string): Promise<AppServerRuntimeConfig> {
    const home = this.#home
    const hooks = config.agentHooks ?? []
    const plugins = await writeAgentHookPlugins(
      path.join(home.runtime.localDesktop.root, 'hooks'),
      new Set([config.driver, ...config.additionalDrivers, ...config.universalDrivers].map((driver) => driver.driverId)),
      hooks,
      rtk
    )
    const headroom = plugins.cursor && await prepareHeadroom(config.environment, plugins.cursor)
    const token = binary
      ? await readFile(path.join(aiMemoryDataDir(os.homedir()), 'auth-tokens', 'default'), 'utf8')
          .then((value) => value.trim())
          .catch(() => '')
      : ''
    const skills = aiMemorySkillPaths(home.aiMemorySkills)
    const primary = (driver: PrimaryDriver): PrimaryDriver => {
      if (!binary && !rtk && !hooks.length) return driver
      switch (driver.driverId) {
        case 'codex':
          // The local host also starts a default Codex process when there are no account lanes.
          return {
            ...driver,
            configOverrides: [...(driver.configOverrides ?? []), ...codexLaunchOverrides(hooks, binary, process.platform, !!rtk)],
            accounts: binary ? driver.accounts?.map((lane) => ({
              ...lane,
              env: {
                ...lane.env,
                NOOP_AI_MEMORY_SKILLS_ROOT: skills.codexSkillsRoot,
                ...(token ? { [AI_MEMORY_AUTH_TOKEN_ENV]: token } : {}),
              },
            })) : driver.accounts,
          }
        case 'claude': {
          const settings = driver.overlay?.settings
          const launch = claudeLaunchSettings(hooks, binary, process.platform, !!rtk)
          for (const [event, groups] of Object.entries(settings?.hooks ?? {})) {
            if (Array.isArray(groups)) launch.hooks[event] = [...groups, ...(launch.hooks[event] ?? [])]
          }
          return {
            ...driver,
            overlay: {
              ...driver.overlay,
              settings: { ...settings, ...launch },
              ...(binary && {
                mcpServers: { ...driver.overlay?.mcpServers, ...aiMemoryClaudeMcpServers(binary) },
                plugins: [...(driver.overlay?.plugins ?? []), skills.claudePlugin],
              }),
            },
          }
        }
        case 'opencode': {
          if (!binary && !plugins.opencode) return driver
          const memory = binary
            ? aiMemoryOpenCodeConfigOverlay({ binary, pluginFile: home.aiMemoryOpenCodePlugin, skillsDir: home.aiMemorySkills })
            : undefined
          const plugin = Array.isArray(driver.configOverlay?.plugin) ? [...driver.configOverlay.plugin] : []
          if (memory) plugin.push(...memory.plugin)
          if (plugins.opencode) plugin.push(pathToFileURL(plugins.opencode).href)
          return { ...driver, configOverlay: { ...driver.configOverlay, ...memory, plugin } }
        }
        case 'pi': {
          const memory = binary
            ? aiMemoryPiOverlay({ extensionFile: home.aiMemoryPiExtension, skillsDir: home.aiMemorySkills })
            : undefined
          const extensions = [...(driver.overlay?.extensions ?? []), ...(memory?.extensions ?? [])]
          if (plugins.pi) extensions.push(plugins.pi)
          return { ...driver, overlay: { ...driver.overlay, ...memory, extensions } }
        }
        default:
          return driver
      }
    }
    const universal = (driver: UniversalDriver): UniversalDriver => {
      if (driver.driverId !== 'cursor' && driver.driverId !== 'copilot') return driver
      const hookPluginDir = plugins[driver.driverId]
      return {
        ...driver,
        ...(hookPluginDir && { hookPluginDir }),
        ...((binary || headroom) && driver.driverId === 'cursor' && {
          environment: {
            ...driver.environment,
            ...(binary && { NOOP_AI_MEMORY_CURSOR_PLUGIN: home.aiMemoryCursorPlugin }),
            ...headroom,
          },
        }),
      }
    }
    return {
      ...config,
      driver: primary(config.driver),
      additionalDrivers: config.additionalDrivers.map(primary),
      universalDrivers: config.universalDrivers.map(universal),
    }
  }
}

// Validate the optional SDK before a Cursor turn can spend any model calls.
async function prepareHeadroom(env: Record<string, string>, plugin: string) {
  const profile = env.NOOP_HEADROOM_PROFILE
  if (!profile || profile === 'off') return
  if (!['coding', 'general', 'balanced'].includes(profile)) {
    throw new Error('NOOP_HEADROOM_PROFILE must be off, coding, general or balanced.')
  }
  if (process.platform === 'win32') throw new Error('Headroom requires a POSIX Cursor shell.')
  const python = path.join(os.homedir(), '.cache/noop/headroom/0.46.0/bin/python3')
  if (!existsSync(python)) throw new Error('Run sh packages/desktop/scripts/prepare-headroom.sh before enabling Headroom.')
  const script = path.join(plugin, 'cursor-headroom.py')
  await writeFileAtomic(script, await readFile(path.resolve(__dirname, '../../resources/cursor-headroom.py'), 'utf8'))
  await promisify(execFile)(python, ['-I', script, profile, '--check'])
  return { NOOP_HEADROOM_PROFILE: profile, NOOP_HEADROOM_PYTHON: python }
}

/** RTK's native hooks produce commands beginning with bare `rtk`. The daemon
 * adopts a fresh environment before each launch, including when switching it off. */
function prepareRtk(env: Record<string, string>) {
  if (env.NOOP_RTK !== '1') return
  const asar = __dirname.indexOf(`${path.sep}app.asar${path.sep}`)
  const searchPath = env.PATH ?? env.Path ?? ''
  const name = process.platform === 'win32' ? 'rtk.exe' : 'rtk'
  if (asar >= 0) {
    const dir = path.join(__dirname.slice(0, asar), 'rtk')
    process.env.PATH = [dir, searchPath].filter(Boolean).join(path.delimiter)
    return path.join(dir, name)
  }
  for (const dir of searchPath.split(path.delimiter)) {
    if (path.isAbsolute(dir) && existsSync(path.join(dir, name))) return path.join(dir, name)
  }
  throw new Error('NOOP_RTK=1 requires rtk on PATH when running Noop from source.')
}

function driverBinary(config: AppServerRuntimeConfig | null, driverId: string) {
  if (!config) return null
  return (
    [config.driver, ...config.additionalDrivers].find((driver) => driver.driverId === driverId)?.binary ??
    config.universalDrivers.find((driver) => driver.driverId === driverId)?.binary ??
    null
  )
}

/** The review model for the whole server (§7): Cursor (model auto), then Codex, Copilot, OpenCode. */
async function providerFor(home: NoopHome, config: AppServerRuntimeConfig | null) {
  const codexExecutable = driverBinary(config, 'codex')
  let codex: { codexHome: string; codexExecutable: string } | null = null
  if (codexExecutable && config) {
    const codexDriver = [config.driver, ...config.additionalDrivers].find((driver) => driver.driverId === 'codex')
    const lanes = codexDriver?.driverId === 'codex' ? [...(codexDriver.accounts ?? [])] : []
    const defaultRef = config.host.codexDefaultAccountRef
    lanes.sort((a, b) => Number(b.accountRef === defaultRef) - Number(a.accountRef === defaultRef))
    for (const { home: codexHome } of lanes) {
      if (await codexHomeHasAccessToken(codexHome)) {
        codex = { codexHome, codexExecutable }
        break
      }
    }
  }
  const copilot = await readDesktopOpenCodeCopilotCredential(home.runtime.localDesktop.openCodeHome).catch(() => null)
  return chooseAiMemoryProvider({
    codex,
    cursorAgent: driverBinary(config, 'cursor'),
    copilotToken: copilot?.state === 'connected' ? copilot.token : null,
    opencodeApiKey: process.env.OPENCODE_API_KEY?.trim() || null,
  })
}

/**
 * The ai-memory binary. Packaged: the app's resources (the bundled daemon
 * runs from inside app.asar). From source: the submodule build, installed
 * outside the repository (which may sit under ~/Desktop, out of reach of
 * background processes), because setup writes this path into every hook command.
 */
async function resolveAiMemoryBinary() {
  // dist/app-server and src/app-server-daemon are both two levels under packages/desktop.
  const repoRoot = path.resolve(__dirname, '..', '..', '..', '..')
  const asar = __dirname.indexOf(`${path.sep}app.asar`)
  if (asar >= 0) {
    return aiMemoryBinaryPath({ packaged: true, resourcesPath: __dirname.slice(0, asar), repoRoot })
  }
  return installAiMemoryDevBuild({ repoRoot, targetDir: aiMemoryDevInstallDir(electronAppDataPath()) })
}

/** Identifies one install of the binary: a new dev install replaces the file by a rename. */
async function binaryBuild(binary: string) {
  const info = await stat(binary)
  return `${info.ino}:${info.mtimeMs}`
}

/** Electron's `app.getPath('appData')`, which dev installs of the binary live under. */
function electronAppDataPath() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support')
  if (process.platform === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
}
