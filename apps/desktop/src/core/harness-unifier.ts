import os from 'node:os'
import {
  readUnifiedMcpRegistry,
  readUnifiedSkillsManifest,
  syncUnifiedMcpRegistry,
  syncUnifiedSkills,
  toPublicUnifiedMcpStatus,
  type PublicUnifiedMcpStatus,
  type UnifiedSkillsSnapshot,
} from '@noop-build/unified-agent-runtime/unifier'
import type { DesktopLocalAgentId } from '../shared/local-agents'
import type { NoopHome } from './noop-home'

export type DesktopHarnessUnifierSnapshot = {
  syncing: boolean
  lastSyncedAt: string | null
  lastReason: string | null
  error: string | null
  skills: {
    skillsDir: string
    totalLoaded: number
    symlinkedCount: number
    createdLinks: number
    updatedLinks: number
    cleanedStaleLinks: number
    items: Array<{
      slug: string
      name: string
      description: string
      skillFilePath: string
      noopSkillPath: string
      targetPath: string
      isSymlink: boolean
      owners: string[]
    }>
  }
  mcp: PublicUnifiedMcpStatus
}

export type HarnessSyncInput = {
  reason: string
  agentIds: readonly DesktopLocalAgentId[]
  extraCodexHomes?: readonly string[]
  extraClaudeConfigDirs?: readonly string[]
  workspaceRoots?: readonly string[]
}

export class DesktopHarnessUnifierController {
  readonly #noopHome: NoopHome
  readonly #homePath: string
  readonly #platform: NodeJS.Platform
  readonly #env: NodeJS.ProcessEnv
  readonly #onChange?: (snapshot: DesktopHarnessUnifierSnapshot) => void
  #operation: Promise<void> = Promise.resolve()
  #syncing = false
  #lastReason: string | null = null
  #error: string | null = null
  #skillsSnapshot: UnifiedSkillsSnapshot | null = null
  #mcpStatus: PublicUnifiedMcpStatus

  constructor(options: {
    noopHome: NoopHome
    homePath?: string
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    onChange?: (snapshot: DesktopHarnessUnifierSnapshot) => void
  }) {
    this.#noopHome = options.noopHome
    this.#homePath = options.homePath ?? os.homedir()
    this.#platform = options.platform ?? process.platform
    this.#env = options.env ?? process.env
    this.#onChange = options.onChange
    this.#mcpStatus = toPublicUnifiedMcpStatus(
      options.noopHome.mcp.registry,
      null
    )
  }

  async initialize(): Promise<DesktopHarnessUnifierSnapshot> {
    const [storedSkills, storedMcp] = await Promise.all([
      readUnifiedSkillsManifest(this.#noopHome.skills.manifest),
      readUnifiedMcpRegistry(this.#noopHome.mcp.registry),
    ])
    this.#skillsSnapshot = storedSkills
    this.#mcpStatus = toPublicUnifiedMcpStatus(
      this.#noopHome.mcp.registry,
      storedMcp
    )
    return this.status()
  }

  status(): DesktopHarnessUnifierSnapshot {
    const skills = this.#skillsSnapshot
    return {
      syncing: this.#syncing,
      lastSyncedAt: skills?.syncedAt ?? this.#mcpStatus.updatedAt ?? null,
      lastReason: this.#lastReason,
      error: this.#error,
      skills: {
        skillsDir: this.#noopHome.skills.root,
        totalLoaded: skills?.stats.totalLoaded ?? 0,
        symlinkedCount: skills?.stats.symlinkedCount ?? 0,
        createdLinks: skills?.stats.createdLinks ?? 0,
        updatedLinks: skills?.stats.updatedLinks ?? 0,
        cleanedStaleLinks: skills?.stats.cleanedStaleLinks ?? 0,
        items: (skills?.skills ?? []).map((entry) => ({
          slug: entry.slug,
          name: entry.name,
          description: entry.description,
          skillFilePath: entry.skillFilePath,
          noopSkillPath: entry.noopSkillPath,
          targetPath: entry.targetPath,
          isSymlink: entry.isSymlink,
          owners: [...new Set(entry.sources.map((s) => s.owner))],
        })),
      },
      mcp: this.#mcpStatus,
    }
  }

  sync(input: HarnessSyncInput): Promise<DesktopHarnessUnifierSnapshot> {
    const run = async () => {
      this.#syncing = true
      this.#error = null
      this.#emit()
      try {
        const [skillsResult, mcpResult] = await Promise.all([
          syncUnifiedSkills({
            noopSkillsDir: this.#noopHome.skills.root,
            manifestPath: this.#noopHome.skills.manifest,
            agentIds: input.agentIds,
            homePath: this.#homePath,
            platform: this.#platform,
            extraCodexHomes: input.extraCodexHomes,
            extraClaudeConfigDirs: input.extraClaudeConfigDirs,
            workspaceRoots: input.workspaceRoots,
          }),
          syncUnifiedMcpRegistry({
            registryPath: this.#noopHome.mcp.registry,
            agentIds: input.agentIds,
            homePath: this.#homePath,
            platform: this.#platform,
            env: this.#env,
            extraCodexHomes: input.extraCodexHomes,
            extraClaudeConfigDirs: input.extraClaudeConfigDirs,
            workspaceRoots: input.workspaceRoots,
          }),
        ])
        this.#skillsSnapshot = skillsResult
        this.#mcpStatus = toPublicUnifiedMcpStatus(
          this.#noopHome.mcp.registry,
          mcpResult
        )
        this.#lastReason = input.reason
      } catch (caught) {
        this.#error =
          caught instanceof Error
            ? caught.message
            : 'Failed to unify skills and MCP configurations.'
      } finally {
        this.#syncing = false
        this.#emit()
      }
      return this.status()
    }

    const next = this.#operation.then(run, run)
    this.#operation = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  #emit() {
    this.#onChange?.(this.status())
  }
}
