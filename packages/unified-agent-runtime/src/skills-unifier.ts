import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isAgentHarnessId, type AgentHarnessId } from './catalog.js'
import { parseSimpleYaml } from './config-parsers.js'

export type SkillSourceOwner = 'universal' | 'noop' | AgentHarnessId

export type UnifiedSkillSourceBinding = {
  owner: SkillSourceOwner
  discoveredPath: string
  wasSymlink: boolean
}

export type UnifiedSkillRecord = {
  /** Slug name used inside `~/.noop/skills/<slug>`. */
  slug: string
  /** Display name parsed from SKILL.md frontmatter or heading. */
  name: string
  /** Concise description parsed from SKILL.md frontmatter or body. */
  description: string
  /** Path inside `~/.noop/skills/<slug>`. */
  noopSkillPath: string
  /** Canonical realpath of the underlying skill directory containing `SKILL.md`. */
  targetPath: string
  /** Path to the `SKILL.md` file inside `targetPath`. */
  skillFilePath: string
  /** Whether `~/.noop/skills/<slug>` is a symlink managed by Noop (`true` for all external skills). */
  isSymlink: boolean
  /** SHA-256 digest of `SKILL.md` for copy-deduplication and change detection. */
  contentSha256: string
  /** Every harness or universal skill root where this skill was found. */
  sources: UnifiedSkillSourceBinding[]
}

export type UnifiedSkillsReconcileStats = {
  totalLoaded: number
  symlinkedCount: number
  createdLinks: number
  updatedLinks: number
  cleanedStaleLinks: number
}

export type UnifiedSkillsSnapshot = {
  version: 1
  skillsDir: string
  syncedAt: string
  activeAgentIds: AgentHarnessId[]
  stats: UnifiedSkillsReconcileStats
  skills: UnifiedSkillRecord[]
}

export type SyncUnifiedSkillsOptions = {
  /** Target Noop skills directory (`~/.noop/skills`). */
  noopSkillsDir: string
  /** Optional manifest path (`~/.noop/config/unified-skills.v1.json`). */
  manifestPath?: string
  /** Active/detected/managed agent harness IDs whose global skill directories should be scanned. */
  agentIds: readonly AgentHarnessId[]
  /** User home directory (defaults to `os.homedir()`). */
  homePath?: string
  /** Platform override for testing symlink modes. */
  platform?: NodeJS.Platform
  /** Additional custom Codex homes (e.g. multi-account lanes) that may contain `skills/`. */
  extraCodexHomes?: readonly string[]
  /** Additional custom Claude config dirs that may contain `skills/`. */
  extraClaudeConfigDirs?: readonly string[]
  /** Optional workspace project roots if project-scoped skills should also be linked. */
  workspaceRoots?: readonly string[]
  /** Maximum directory depth when scanning skill pack subdirectories (default 3). */
  maxScanDepth?: number
}

const IGNORED_SKILL_DIR_NAMES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.DS_Store',
  '.system',
  '.cache',
  '.kits',
  'node_modules',
  '__pycache__',
  'references',
  'scripts',
  'assets',
  'templates',
  'examples',
])

/**
 * Resolves the global skill directories associated with a given agent harness.
 * Follows the 2026 Agent Skills (`SKILL.md` / `.agents/skills`) ecosystem conventions.
 */
export function getHarnessGlobalSkillDirs(
  agentId: AgentHarnessId,
  homePath: string,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const xdgConfig =
    env.XDG_CONFIG_HOME?.trim() || path.join(homePath, '.config')

  switch (agentId) {
    case 'claude':
      return [path.join(homePath, '.claude', 'skills')]
    case 'codex':
      return [
        path.join(homePath, '.codex', 'skills'),
        path.join(homePath, '.agents', 'skills'),
      ]
    case 'opencode':
      return [
        path.join(xdgConfig, 'opencode', 'skills'),
        path.join(homePath, '.opencode', 'skills'),
      ]
    case 'cursor':
      return [path.join(homePath, '.cursor', 'skills')]
    case 'pi':
      return [
        path.join(homePath, '.pi', 'agent', 'skills'),
        path.join(homePath, '.pi', 'skills'),
        path.join(homePath, '.agents', 'skills'),
      ]
    case 'omp':
      return [
        path.join(homePath, '.omp', 'skills'),
        path.join(homePath, '.agents', 'skills'),
      ]
    case 'gemini':
      return [path.join(homePath, '.gemini', 'skills')]
    case 'antigravity':
      return [
        path.join(homePath, '.gemini', 'config', 'skills'),
        path.join(homePath, '.gemini', 'antigravity', 'skills'),
      ]
    case 'copilot':
      return [path.join(homePath, '.copilot', 'skills')]
    case 'hermes': {
      const hermesHome =
        env.HERMES_HOME?.trim() || path.join(homePath, '.hermes')
      return [path.join(hermesHome, 'skills')]
    }
    case 'goose':
      return [
        path.join(xdgConfig, 'goose', 'skills'),
        path.join(homePath, '.goose', 'skills'),
      ]
    case 'amp':
      return [
        path.join(xdgConfig, 'agents', 'skills'),
        path.join(homePath, '.amp', 'skills'),
      ]
    case 'droid':
      return [path.join(homePath, '.factory', 'skills')]
    case 'kimi':
      return [
        path.join(homePath, '.kimi', 'skills'),
        path.join(homePath, '.kimi-code', 'skills'),
        path.join(homePath, '.agents', 'skills'),
      ]
    case 'qwen-code':
      return [path.join(homePath, '.qwen', 'skills')]
    case 'mistral-vibe':
      return [path.join(homePath, '.vibe', 'skills')]
    case 'kilo':
      return [
        path.join(homePath, '.kilo', 'skills'),
        path.join(xdgConfig, 'kilo', 'skills'),
      ]
    case 'kiro':
      return [path.join(homePath, '.kiro', 'skills')]
    case 'crush':
      return [
        path.join(xdgConfig, 'crush', 'skills'),
        path.join(homePath, '.crush', 'skills'),
      ]
    case 'aug':
      return [path.join(homePath, '.augment', 'skills')]
    case 'cline':
      return [
        path.join(homePath, '.cline', 'skills'),
        path.join(homePath, '.agents', 'skills'),
      ]
    case 'continue':
      return [path.join(homePath, '.continue', 'skills')]
    case 'devin':
      return [
        path.join(xdgConfig, 'devin', 'skills'),
        path.join(homePath, '.devin', 'skills'),
      ]
    case 'trae':
      return [path.join(homePath, '.trae', 'skills')]
    case 'openclaude':
      return [path.join(homePath, '.openclaude', 'skills')]
    case 'codebuddy':
      return [path.join(homePath, '.codebuddy', 'skills')]
    case 'autohand':
      return [path.join(homePath, '.autohand', 'skills')]
    case 'mimo-code':
      return [path.join(homePath, '.mimo', 'skills')]
    case 'prime-agent':
      return [path.join(homePath, '.prime-agent', 'skills')]
    case 'qoder':
      return [path.join(homePath, '.qoder', 'skills')]
    case 'qoder-cn':
      return [path.join(homePath, '.qoder-cn', 'skills')]
    case 'codebuff':
      return [path.join(homePath, '.codebuff', 'skills')]
    case 'freebuff':
      return [path.join(homePath, '.freebuff', 'skills')]
    case 'command-code':
      return [path.join(homePath, '.commandcode', 'skills')]
    case 'rovo':
      return [path.join(homePath, '.rovodev', 'skills')]
    case 'grok':
      return [path.join(homePath, '.grok', 'skills')]
    case 'zcode':
      return [path.join(homePath, '.zcode', 'skills')]
    case 'aider':
      return [
        path.join(homePath, '.aider', 'skills'),
        path.join(homePath, '.aider-desk', 'skills'),
      ]
    case 'ante':
    case 'muse':
    case 'dsh':
    case 'jcode':
      return [path.join(homePath, `.${agentId}`, 'skills')]
  }
}

export function getUniversalSkillDirs(
  homePath: string,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const xdgConfig =
    env.XDG_CONFIG_HOME?.trim() || path.join(homePath, '.config')
  return [
    path.join(homePath, '.agents', 'skills'),
    path.join(xdgConfig, 'agents', 'skills'),
  ]
}

type DiscoveredCandidate = {
  owner: SkillSourceOwner
  discoveredPath: string
  targetRealpath: string
  wasSymlink: boolean
  folderSlug: string
  name: string
  description: string
  contentSha256: string
}

/**
 * Scans universal `.agents/skills` roots plus all active agent harness global skill
 * directories, symlinks every discovered skill into `noopSkillsDir` (`~/.noop/skills`),
 * cleans up broken or stale symlinks, and returns the loaded skill catalog.
 */
export async function syncUnifiedSkills(
  options: SyncUnifiedSkillsOptions
): Promise<UnifiedSkillsSnapshot> {
  const homePath = path.resolve(options.homePath ?? os.homedir())
  const platform = options.platform ?? process.platform
  const maxScanDepth = options.maxScanDepth ?? 3
  const noopSkillsDir = path.resolve(options.noopSkillsDir)

  await mkdir(noopSkillsDir, { recursive: true, mode: 0o700 })
  const noopSkillsRealpath = await realpath(noopSkillsDir).catch(
    () => noopSkillsDir
  )

  const uniqueAgents: AgentHarnessId[] = []
  const seenAgentSet = new Set<AgentHarnessId>()
  for (const id of options.agentIds) {
    if (isAgentHarnessId(id) && !seenAgentSet.has(id)) {
      seenAgentSet.add(id)
      uniqueAgents.push(id)
    }
  }

  // Ordered scan roots:
  // 1. Native non-symlink skills placed directly inside `~/.noop/skills`
  // 2. Universal Agent Skills standard roots (`~/.agents/skills`, `~/.config/agents/skills`)
  // 3. Per-harness global skill directories for all active/connected agents
  // 4. Optional workspace project `.agents/skills` & harness skill directories
  const scanRoots: Array<{ owner: SkillSourceOwner; rootDir: string }> = []
  const seenRootByOwner = new Set<string>()
  const pushRoot = (owner: SkillSourceOwner, rootDir: string) => {
    const resolved = path.resolve(rootDir)
    const key = `${owner}::${resolved}`
    if (seenRootByOwner.has(key)) return
    seenRootByOwner.add(key)
    scanRoots.push({ owner, rootDir: resolved })
  }

  for (const universalDir of getUniversalSkillDirs(homePath)) {
    pushRoot('universal', universalDir)
  }

  for (const agentId of uniqueAgents) {
    for (const dir of getHarnessGlobalSkillDirs(agentId, homePath)) {
      pushRoot(agentId, dir)
    }
  }

  for (const extraCodexHome of options.extraCodexHomes ?? []) {
    if (extraCodexHome.trim()) {
      pushRoot('codex', path.join(extraCodexHome, 'skills'))
    }
  }
  for (const extraClaudeDir of options.extraClaudeConfigDirs ?? []) {
    if (extraClaudeDir.trim()) {
      pushRoot('claude', path.join(extraClaudeDir, 'skills'))
    }
  }

  for (const wsRoot of options.workspaceRoots ?? []) {
    if (!wsRoot.trim()) continue
    pushRoot('universal', path.join(wsRoot, '.agents', 'skills'))
    if (seenAgentSet.has('claude')) {
      pushRoot('claude', path.join(wsRoot, '.claude', 'skills'))
    }
    if (seenAgentSet.has('codex')) {
      pushRoot('codex', path.join(wsRoot, '.codex', 'skills'))
    }
    if (seenAgentSet.has('opencode')) {
      pushRoot('opencode', path.join(wsRoot, '.opencode', 'skills'))
    }
    if (seenAgentSet.has('cursor')) {
      pushRoot('cursor', path.join(wsRoot, '.cursor', 'skills'))
    }
  }

  const rawCandidates: DiscoveredCandidate[] = []

  // Preserve any real (non-symlink) custom skill directories placed directly in `~/.noop/skills`
  const existingNoopEntries = await readdir(noopSkillsDir, {
    withFileTypes: true,
  }).catch(() => [])
  for (const entry of existingNoopEntries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = path.join(noopSkillsDir, entry.name)
    const lst = await lstat(fullPath).catch(() => null)
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) continue
    const parsed = await inspectSkillDir(fullPath, 'noop', false)
    if (parsed) rawCandidates.push(parsed)
  }

  for (const { owner, rootDir } of scanRoots) {
    if (path.resolve(rootDir) === noopSkillsDir) continue
    const rootStat = await lstat(rootDir).catch(() => null)
    if (!rootStat) continue
    const rootIsSymlink = rootStat.isSymbolicLink()
    const resolvedRootStat = rootIsSymlink
      ? await stat(rootDir).catch(() => null)
      : rootStat
    if (!resolvedRootStat?.isDirectory()) continue
    const rootReal = await realpath(rootDir).catch(() => rootDir)
    if (
      rootReal === noopSkillsRealpath ||
      rootReal.startsWith(`${noopSkillsRealpath}${path.sep}`)
    ) {
      continue
    }

    await collectSkillsInRoot({
      currentDir: rootDir,
      owner,
      inheritedSymlink: rootIsSymlink,
      noopSkillsRealpath,
      depth: 0,
      maxDepth: maxScanDepth,
      out: rawCandidates,
    })
  }

  // Deduplicate candidates:
  // 1. Group identical `targetRealpath` together
  // 2. Merge copied duplicates that share both `folderSlug` and `contentSha256`
  type AggregatedSkill = {
    primary: DiscoveredCandidate
    sources: UnifiedSkillSourceBinding[]
  }
  const byRealpath = new Map<string, AggregatedSkill>()

  for (const cand of rawCandidates) {
    const existing = byRealpath.get(cand.targetRealpath)
    const sourceBinding: UnifiedSkillSourceBinding = {
      owner: cand.owner,
      discoveredPath: cand.discoveredPath,
      wasSymlink: cand.wasSymlink,
    }
    if (existing) {
      if (
        !existing.sources.some(
          (s) =>
            s.owner === sourceBinding.owner &&
            s.discoveredPath === sourceBinding.discoveredPath
        )
      ) {
        existing.sources.push(sourceBinding)
      }
      if (ownerPriority(cand.owner) < ownerPriority(existing.primary.owner)) {
        existing.primary = cand
      }
      continue
    }
    byRealpath.set(cand.targetRealpath, {
      primary: cand,
      sources: [sourceBinding],
    })
  }

  // Copy-dedup pass: if two distinct directories have the same folderSlug AND identical SKILL.md sha256,
  // unify them onto the higher-priority canonical directory (e.g. `~/.agents/skills/<slug>`).
  const byCopyKey = new Map<string, AggregatedSkill>()
  const distinctSkills: AggregatedSkill[] = []

  const sortedGroups = [...byRealpath.values()].sort(
    (a, b) =>
      ownerPriority(a.primary.owner) - ownerPriority(b.primary.owner) ||
      a.primary.folderSlug.localeCompare(b.primary.folderSlug)
  )

  for (const group of sortedGroups) {
    const copyKey = `${group.primary.folderSlug}::${group.primary.contentSha256}`
    const canonicalCopy = byCopyKey.get(copyKey)
    if (canonicalCopy && group.primary.owner !== 'noop') {
      for (const src of group.sources) {
        if (
          !canonicalCopy.sources.some(
            (s) =>
              s.owner === src.owner && s.discoveredPath === src.discoveredPath
          )
        ) {
          canonicalCopy.sources.push(src)
        }
      }
      continue
    }
    byCopyKey.set(copyKey, group)
    distinctSkills.push(group)
  }

  // Assign collision-free slugs inside `~/.noop/skills/<slug>`
  const desiredBySlug = new Map<
    string,
    { slug: string; group: AggregatedSkill }
  >()
  for (const group of distinctSkills) {
    const baseSlug = sanitizeSkillSlug(group.primary.folderSlug)
    let assignedSlug = baseSlug
    if (desiredBySlug.has(assignedSlug)) {
      const ownerSuffix = sanitizeSkillSlug(group.primary.owner)
      assignedSlug = `${baseSlug}--${ownerSuffix}`
      let counter = 2
      while (desiredBySlug.has(assignedSlug)) {
        assignedSlug = `${baseSlug}--${ownerSuffix}-${counter}`
        counter += 1
      }
    }
    desiredBySlug.set(assignedSlug, { slug: assignedSlug, group })
  }

  // Reconcile symlinks inside `~/.noop/skills`:
  // 1. Clean up stale / dangling symlinks
  // 2. Create or update desired symlinks
  let createdLinks = 0
  let updatedLinks = 0
  let cleanedStaleLinks = 0

  const currentDirEntries = await readdir(noopSkillsDir, {
    withFileTypes: true,
  }).catch(() => [])

  for (const entry of currentDirEntries) {
    if (entry.name.startsWith('.')) continue
    const entryPath = path.join(noopSkillsDir, entry.name)
    const entryLstat = await lstat(entryPath).catch(() => null)
    if (!entryLstat || !entryLstat.isSymbolicLink()) continue

    const desired = desiredBySlug.get(entry.name)
    const resolvedTarget = await realpath(entryPath).catch(() => null)

    if (!desired || desired.group.primary.owner === 'noop') {
      await unlink(entryPath).catch(() => undefined)
      cleanedStaleLinks += 1
      continue
    }

    if (!resolvedTarget) {
      // Broken / dangling symlink
      await unlink(entryPath).catch(() => undefined)
      cleanedStaleLinks += 1
      continue
    }
  }

  const symlinkType = platform === 'win32' ? 'junction' : 'dir'
  const finalRecords: UnifiedSkillRecord[] = []

  for (const [slug, { group }] of [...desiredBySlug.entries()].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const linkPath = path.join(noopSkillsDir, slug)
    const isNativeNoopDir = group.primary.owner === 'noop'

    if (!isNativeNoopDir) {
      const existingStat = await lstat(linkPath).catch(() => null)
      if (!existingStat) {
        await symlink(group.primary.targetRealpath, linkPath, symlinkType)
        createdLinks += 1
      } else if (existingStat.isSymbolicLink()) {
        const currentReal = await realpath(linkPath).catch(() => null)
        const rawLinkTarget = await readlink(linkPath).catch(() => null)
        if (
          currentReal !== group.primary.targetRealpath &&
          rawLinkTarget !== group.primary.targetRealpath
        ) {
          await unlink(linkPath).catch(() => undefined)
          await symlink(group.primary.targetRealpath, linkPath, symlinkType)
          updatedLinks += 1
        }
      } else {
        // Real directory already occupies `linkPath` — never delete user directories.
        continue
      }
    }

    finalRecords.push({
      slug,
      name: group.primary.name,
      description: group.primary.description,
      noopSkillPath: linkPath,
      targetPath: group.primary.targetRealpath,
      skillFilePath: path.join(group.primary.targetRealpath, 'SKILL.md'),
      isSymlink: !isNativeNoopDir,
      contentSha256: group.primary.contentSha256,
      sources: group.sources,
    })
  }

  const snapshot: UnifiedSkillsSnapshot = {
    version: 1,
    skillsDir: noopSkillsDir,
    syncedAt: new Date().toISOString(),
    activeAgentIds: uniqueAgents,
    stats: {
      totalLoaded: finalRecords.length,
      symlinkedCount: finalRecords.filter((r) => r.isSymlink).length,
      createdLinks,
      updatedLinks,
      cleanedStaleLinks,
    },
    skills: finalRecords,
  }

  if (options.manifestPath) {
    await writeAtomicJson(options.manifestPath, snapshot)
  }

  return snapshot
}

export async function readUnifiedSkillsManifest(
  manifestPath: string
): Promise<UnifiedSkillsSnapshot | null> {
  try {
    const raw = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      (raw as { version?: unknown }).version === 1 &&
      Array.isArray((raw as { skills?: unknown }).skills)
    ) {
      return raw as UnifiedSkillsSnapshot
    }
    return null
  } catch {
    return null
  }
}

async function collectSkillsInRoot(input: {
  currentDir: string
  owner: SkillSourceOwner
  inheritedSymlink: boolean
  noopSkillsRealpath: string
  depth: number
  maxDepth: number
  out: DiscoveredCandidate[]
}): Promise<void> {
  if (input.depth > input.maxDepth) return
  const entries = await readdir(input.currentDir, {
    withFileTypes: true,
  }).catch(() => [])

  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED_SKILL_DIR_NAMES.has(entry.name)) {
      continue
    }
    const candidatePath = path.join(input.currentDir, entry.name)
    const entryLstat = await lstat(candidatePath).catch(() => null)
    if (!entryLstat) continue
    const isSymlink = input.inheritedSymlink || entryLstat.isSymbolicLink()
    const targetStat = entryLstat.isSymbolicLink()
      ? await stat(candidatePath).catch(() => null)
      : entryLstat
    if (!targetStat?.isDirectory()) continue

    const targetReal = await realpath(candidatePath).catch(() => null)
    if (
      !targetReal ||
      targetReal === input.noopSkillsRealpath ||
      targetReal.startsWith(`${input.noopSkillsRealpath}${path.sep}`)
    ) {
      continue
    }

    const inspected = await inspectSkillDir(candidatePath, input.owner, isSymlink)
    if (inspected) {
      input.out.push(inspected)
      // Once a directory is recognized as a skill (`SKILL.md`), do not recurse into its internal subdirs.
      continue
    }

    if (input.depth + 1 <= input.maxDepth) {
      await collectSkillsInRoot({
        ...input,
        currentDir: candidatePath,
        inheritedSymlink: isSymlink,
        depth: input.depth + 1,
      })
    }
  }
}

async function inspectSkillDir(
  candidatePath: string,
  owner: SkillSourceOwner,
  wasSymlink: boolean
): Promise<DiscoveredCandidate | null> {
  const targetRealpath = await realpath(candidatePath).catch(() => null)
  if (!targetRealpath) return null
  const skillMdPath = path.join(targetRealpath, 'SKILL.md')
  let content: string
  try {
    content = await readFile(skillMdPath, 'utf8')
  } catch {
    return null
  }

  const contentSha256 = createHash('sha256').update(content).digest('hex')
  const folderSlug = path.basename(candidatePath)
  const meta = parseSkillMarkdownMetadata(content, folderSlug)

  return {
    owner,
    discoveredPath: candidatePath,
    targetRealpath,
    wasSymlink,
    folderSlug,
    name: meta.name,
    description: meta.description,
    contentSha256,
  }
}

export function parseSkillMarkdownMetadata(
  markdown: string,
  fallbackName: string
): { name: string; description: string } {
  const normalized = markdown.replace(/^\uFEFF/, '')
  let frontmatterName: string | undefined
  let frontmatterDesc: string | undefined
  let body = normalized

  if (normalized.startsWith('---\n') || normalized.startsWith('---\r\n')) {
    const endMatch = /\r?\n---\s*(?:\r?\n|$)/.exec(normalized.slice(3))
    if (endMatch && endMatch.index !== undefined) {
      const yamlSource = normalized.slice(3, 3 + endMatch.index)
      body = normalized.slice(3 + endMatch.index + endMatch[0].length)
      try {
        const parsed = parseSimpleYaml(yamlSource)
        if (typeof parsed.name === 'string' && parsed.name.trim()) {
          frontmatterName = parsed.name.trim()
        }
        if (
          typeof parsed.description === 'string' &&
          parsed.description.trim()
        ) {
          frontmatterDesc = parsed.description.trim()
        }
      } catch {
        // Fall through to markdown heading/paragraph extraction
      }
    }
  }

  let headingName: string | undefined
  let firstParagraph: string | undefined
  const paragraphLines: string[] = []

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) {
      if (paragraphLines.length > 0) {
        firstParagraph = paragraphLines.join(' ')
        break
      }
      continue
    }
    if (line.startsWith('#')) {
      if (!headingName) {
        headingName = line.replace(/^#+\s*/, '').trim()
      }
      continue
    }
    if (line.startsWith('```') || line.startsWith('<!--')) continue
    paragraphLines.push(line)
  }
  if (!firstParagraph && paragraphLines.length > 0) {
    firstParagraph = paragraphLines.join(' ')
  }

  return {
    name: frontmatterName || headingName || fallbackName,
    description: (frontmatterDesc || firstParagraph || '').slice(0, 320),
  }
}

function sanitizeSkillSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'skill'
}

function ownerPriority(owner: SkillSourceOwner): number {
  if (owner === 'noop') return 0
  if (owner === 'universal') return 1
  if (owner === 'claude') return 2
  if (owner === 'codex') return 3
  if (owner === 'opencode') return 4
  if (owner === 'cursor') return 5
  return 10
}

async function writeAtomicJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  await chmod(tmpPath, 0o600).catch(() => undefined)
  await rename(tmpPath, filePath)
}
