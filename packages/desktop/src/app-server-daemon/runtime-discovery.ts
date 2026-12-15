import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  LocalRuntimePrimaryDriverConfig,
  LocalRuntimeUniversalDriverConfig,
} from '@noop-build/local-runtime-host' with { 'resolution-mode': 'import' }
import { selectDesktopClaudeRuntime } from '../core/claude-runtime-selection'
import { readAgentHooks } from '../core/agent-hooks'
import { LOCAL_CODEX_ACCOUNT_REF } from '../core/codex-profile-ids'
import { buildCodexRuntimeLanes } from '../core/codex-runtime-lanes'
import { selectDesktopCodexRuntime } from '../core/codex-runtime-selection'
import { discoverDeepAgents } from '../core/deep-agent-discovery'
import { DesktopDriverPreferenceController, installedDesktopDrivers } from '../core/driver-preference'
import { storedMemoryEnabled } from '../core/desktop-appearance'
import {
  type ClaudeEffort,
  HARNESS_OVERRIDE_IDS,
  type HarnessOverrides,
  HarnessOverridesStore,
  overlayCodexConfigOverrides,
  overlayModelRef,
} from '../core/harness-overrides'
import type { NoopHome } from '../core/noop-home'
import { selectDesktopOpenCodeRuntime } from '../core/opencode-runtime-selection'
import type { AppServerRuntimeConfig } from './protocol'

/**
 * The runtime config of a daemon no Desktop configured: the user's own
 * installed harnesses and logins, found the way Desktop finds them, with the
 * driver homes Desktop uses.
 */
export async function discoverRuntimeConfig(home: NoopHome): Promise<AppServerRuntimeConfig> {
  const agents = (await discoverDeepAgents()).agents
  const local = home.runtime.localDesktop
  const primary: LocalRuntimePrimaryDriverConfig[] = []
  const universal: LocalRuntimeUniversalDriverConfig[] = []
  const overrides: HarnessOverrides = await new HarnessOverridesStore(home.config.harnessOverrides)
    .initialize()
    .catch(() => ({}))

  const codex = await selectDesktopCodexRuntime({
    agents,
    env: process.env,
    homePath: os.homedir(),
    noopUserDataPath: local.root,
  }).catch(() => null)
  if (codex) {
    primary.push({
      driverId: 'codex',
      binary: codex.binary,
      binarySha256: codex.sha256,
      home: local.fallbackCodexHome,
      // The user's own Codex login, as Desktop's default Codex account.
      accounts: buildCodexRuntimeLanes({
        noopHome: home,
        accounts: [
          {
            accountRef: LOCAL_CODEX_ACCOUNT_REF,
            home: process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'),
            quotaFile: path.join(local.state, 'codex-quota.json'),
            kind: 'chatgpt',
          },
        ],
      }).map((lane) => ({
        ...lane,
        configOverrides: [...(lane.configOverrides ?? []), ...overlayCodexConfigOverrides(overrides)],
      })),
    })
  }
  const claude = await selectDesktopClaudeRuntime({ agents, env: process.env }).catch(() => null)
  if (claude) {
    // No accounts: the runtime runs the user's own `claude` login (~/.claude).
    primary.push({
      driverId: 'claude',
      binary: claude.binary,
      binarySha256: claude.sha256,
      home: local.fallbackClaudeHome,
      ...(overrides.claude?.effort ? { overlay: { effort: overrides.claude.effort as ClaudeEffort } } : {}),
    })
  }
  const openCode = await selectDesktopOpenCodeRuntime({
    agents,
    env: process.env,
    homePath: os.homedir(),
    noopUserDataPath: local.root,
  }).catch(() => null)
  if (openCode) {
    primary.push({
      driverId: 'opencode',
      binary: openCode.binary,
      binarySha256: openCode.sha256,
      home: local.openCodeHome,
    })
  }
  for (const agent of agents) {
    if (agent.id === 'pi' || agent.id === 'hermes') {
      primary.push({
        driverId: agent.id,
        binary: agent.executablePath,
        binarySha256: await sha256File(agent.executablePath),
        home: path.join(local.state, `${agent.id}-home`),
      })
    } else if (agent.id !== 'codex' && agent.id !== 'claude' && agent.id !== 'opencode') {
      universal.push({ driverId: agent.id, binary: agent.executablePath })
    }
  }
  // The primary driver follows Desktop's rule: its preference when installed, else the first installed one.
  const preferred = (
    await new DesktopDriverPreferenceController({
      userDataDirectory: home.config.root,
      environmentOverride: process.env.NOOP_DESKTOP_AGENT_DRIVER,
    }).initialize(installedDesktopDrivers(agents, process.env))
  ).driverId
  primary.sort((a, b) => Number(b.driverId === preferred) - Number(a.driverId === preferred))
  const [driver, ...additionalDrivers] = primary
  if (!driver) {
    throw new Error('No supported agent CLI found on PATH (codex, claude, opencode, pi, or hermes).')
  }
  return {
    driver,
    additionalDrivers,
    universalDrivers: universal,
    // Threads pass their own `cwd`; this entry only gives them the default execution profile.
    projects: [{ projectId: 'noop-cli', workspaceRoot: os.homedir() }],
    environment: stringEnvironment(process.env),
    aiMemoryEnabled: await storedMemoryEnabled(home.config.root),
    agentHooks: await readAgentHooks(home.config.agentHooks),
    host: {
      availableAgentIds: agents.map((agent) => agent.id),
      codexDefaultAccountRef: codex ? LOCAL_CODEX_ACCOUNT_REF : null,
      claudeDefaultAccountRef: null,
      claudeModels: {},
      cliModels: {},
      defaultModelRefs: defaultModelRefs(overrides),
      projects: [],
      productBffUrl: null,
    },
  }
}

/** The user's default-model overlays, as Desktop set them. */
function defaultModelRefs(overrides: HarnessOverrides) {
  const refs: Record<string, string> = {}
  for (const harness of HARNESS_OVERRIDE_IDS) {
    const ref = overlayModelRef(overrides, harness)
    if (ref) refs[harness] = ref
  }
  return refs
}

export function stringEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
}

async function sha256File(filePath: string) {
  return createHash('sha256').update(await readFile(filePath)).digest('hex')
}
