import { execFile } from 'node:child_process'
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type {
  DesktopWorkspaceFile,
  DesktopWorkspacePreviewStatus,
  DesktopWorkspaceStatus,
} from '../shared/desktop-api'
import {
  DesktopLocalPreviewPublicError,
  type createDesktopLocalPreviewManager,
} from './local-preview'
import { projectIdForRoot } from './project-id'

const STATE_FILE = 'desktop-workspace.v2.json'
const MAX_FILES = 5_000
const MAX_DEPTH = 12
const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.next',
  '.turbo',
  'coverage',
  'dist',
  'node_modules',
  'release',
  'build',
])

const execFileAsync = promisify(execFile)

type PreviewManager = ReturnType<typeof createDesktopLocalPreviewManager>
type DesktopProjectEntry = { projectId: string; root: string }

export function createDesktopWorkspaceController(options: {
  initialRoot: string
  userDataDirectory: string
  /** NOOP_HOME: the only place a missing project folder is recreated. */
  noopHomeRoot: string
  preferInitialRoot: boolean
  previews: PreviewManager
  onChange?(status: DesktopWorkspaceStatus): void
}) {
  let root = ''
  let activeProjectId = ''
  let projects: DesktopProjectEntry[] = []
  let previewFailure: DesktopWorkspacePreviewStatus | null = null
  let operation: Promise<unknown> = Promise.resolve()

  const serialize = <T>(work: () => Promise<T>) => {
    const next = operation.then(work, work)
    operation = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const canonicalDirectory = async (candidate: string) => {
    const canonical = await realpath(candidate)
    const metadata = await lstat(canonical)
    if (!metadata.isDirectory()) {
      throw new Error('Selected workspace is not a directory.')
    }
    return canonical
  }

  // A listed project always has a folder, and Noop only creates folders inside
  // its own home. A missing folder there (a bot's) is recreated in place. One
  // anywhere else (a repo from before bots, since moved or deleted) is not
  // recreated: the project moves to a folder of its own under the workspaces
  // directory, as does one that cannot be recreated.
  const existingProjectRoot = async (project: DesktopProjectEntry) => {
    try {
      return await canonicalDirectory(project.root)
    } catch {
      // Falls through to recreate or move it.
    }
    const home = path.resolve(options.noopHomeRoot)
    if (path.resolve(project.root).startsWith(`${home}${path.sep}`)) {
      try {
        await mkdir(project.root, { recursive: true })
        return await canonicalDirectory(project.root)
      } catch {
        // Falls through to move it.
      }
    }
    const moved = path.join(options.userDataDirectory, project.projectId)
    await mkdir(moved, { recursive: true, mode: 0o700 })
    return await canonicalDirectory(moved)
  }

  const resolveProjectRoot = (projectId?: string) => {
    const targetId = projectId || activeProjectId
    const found = projects.find((entry) => entry.projectId === targetId)
    if (!found) {
      if (root) return root
      throw new Error('Local project does not exist.')
    }
    return found.root
  }

  const resolveJailedPath = async (
    projectRoot: string,
    relativePath = ''
  ) => {
    if (relativePath.includes('\0')) {
      throw new Error('Invalid file path.')
    }
    const cleanRel = relativePath.replace(/^[/\\]+/, '')
    const resolved = cleanRel
      ? path.resolve(projectRoot, cleanRel)
      : projectRoot
    if (
      resolved !== projectRoot &&
      !resolved.startsWith(`${projectRoot}${path.sep}`)
    ) {
      throw new Error('Path escapes workspace root.')
    }
    try {
      const realCheck = await realpath(resolved)
      if (
        realCheck !== projectRoot &&
        !realCheck.startsWith(`${projectRoot}${path.sep}`)
      ) {
        throw new Error('Resolved path escapes workspace root.')
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('escapes workspace root')
      ) {
        throw error
      }
    }
    return resolved
  }

  const readGitignoreRules = async (projectRoot: string) => {
    const exactNames = new Set<string>()
    const relPrefixes = new Set<string>()
    try {
      const text = await readFile(path.join(projectRoot, '.gitignore'), 'utf8')
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#') || line.startsWith('!')) continue
        const clean = line.replace(/\/+$/, '')
        if (!clean) continue
        if (clean.startsWith('/')) {
          relPrefixes.add(clean.slice(1))
        } else if (clean.includes('/')) {
          relPrefixes.add(clean)
        } else if (!clean.includes('*')) {
          exactNames.add(clean)
        }
      }
    } catch {
      // Optional .gitignore
    }
    return { exactNames, relPrefixes }
  }

  // Paths git itself reports as ignored, honoring nested .gitignore files and
  // wildcard patterns that readGitignoreRules cannot express. Empty when the
  // root is not a git work tree.
  const readGitIgnoredPaths = async (projectRoot: string) => {
    try {
      const { stdout } = await execFileAsync(
        'git',
        [
          'ls-files',
          '--others',
          '--ignored',
          '--exclude-standard',
          '--directory',
          '-z',
        ],
        { cwd: projectRoot, maxBuffer: 32 * 1024 * 1024 }
      )
      return new Set(
        stdout
          .split('\0')
          .filter(Boolean)
          .map((entry) => entry.replace(/\/+$/, ''))
      )
    } catch {
      return new Set<string>()
    }
  }

  const persistedCatalog = async () => {
    if (options.preferInitialRoot) return null
    try {
      const parsed = JSON.parse(
        await readFile(path.join(options.userDataDirectory, STATE_FILE), 'utf8')
      ) as {
        version?: unknown
        activeProjectId?: unknown
        projects?: unknown
      }
      if (
        parsed.version !== 2 ||
        typeof parsed.activeProjectId !== 'string' ||
        !Array.isArray(parsed.projects)
      ) {
        return null
      }
      const entries = parsed.projects.flatMap((entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        'projectId' in entry &&
        typeof entry.projectId === 'string' &&
        'root' in entry &&
        typeof entry.root === 'string'
          ? [{ projectId: entry.projectId, root: entry.root }]
          : []
      )
      return entries.length > 0
        ? { activeProjectId: parsed.activeProjectId, projects: entries }
        : null
    } catch {
      return null
    }
  }

  const persistCatalog = async () => {
    await mkdir(options.userDataDirectory, { recursive: true, mode: 0o700 })
    const target = path.join(options.userDataDirectory, STATE_FILE)
    const temporary = `${target}.tmp`
    try {
      await writeFile(
        temporary,
        `${JSON.stringify({
          version: 2,
          activeProjectId,
          projects,
        })}\n`,
        { mode: 0o600 }
      )
      await chmod(temporary, 0o600)
      await rename(temporary, target)
      await chmod(target, 0o600)
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }

  const scanFilesForRoot = async (targetRoot: string) => {
    const files: DesktopWorkspaceFile[] = []
    let truncated = false
    const [ignoreRules, gitIgnoredPaths] = await Promise.all([
      readGitignoreRules(targetRoot),
      readGitIgnoredPaths(targetRoot),
    ])

    const isEntryIgnored = (name: string, normalizedRel: string, isDir: boolean) => {
      if (isDir && IGNORED_DIRECTORIES.has(name)) return true
      if (ignoreRules.exactNames.has(name)) return true
      if (gitIgnoredPaths.has(normalizedRel)) return true
      for (const prefix of ignoreRules.relPrefixes) {
        if (
          normalizedRel === prefix ||
          normalizedRel.startsWith(`${prefix}/`)
        ) {
          return true
        }
      }
      return false
    }

    // Scan level by level so that, when MAX_FILES truncates a large project,
    // shallow entries (root files, top-level folders) are kept over deep ones.
    const childrenByParent = new Map<string, DesktopWorkspaceFile[]>()
    let total = 0
    let level = [{ directory: targetRoot, relativeParent: '', ignored: false }]
    for (let depth = 1; level.length > 0; depth += 1) {
      if (depth > MAX_DEPTH) {
        truncated = true
        break
      }
      const nextLevel: typeof level = []
      for (const { directory, relativeParent, ignored: ancestorIgnored } of level) {
        let entries
        try {
          entries = await readdir(directory, { withFileTypes: true })
        } catch {
          continue
        }
        entries.sort((left, right) => {
          if (left.isDirectory() !== right.isDirectory()) {
            return left.isDirectory() ? -1 : 1
          }
          return left.name.localeCompare(right.name)
        })
        const children: DesktopWorkspaceFile[] = []
        for (const entry of entries) {
          if (total >= MAX_FILES) {
            truncated = true
            break
          }
          if (entry.name === '.git') continue
          const relativePath = relativeParent
            ? path.join(relativeParent, entry.name)
            : entry.name
          const normalizedRel = relativePath.replaceAll(path.sep, '/')
          const kind = entry.isSymbolicLink()
            ? 'symlink'
            : entry.isDirectory()
              ? 'directory'
              : 'file'
          const ignored =
            ancestorIgnored ||
            isEntryIgnored(entry.name, normalizedRel, kind === 'directory')
          if (ignored) continue
          children.push({
            name: entry.name,
            relativePath: normalizedRel,
            kind,
            depth,
            ...(ignored ? { ignored: true } : {}),
          })
          total += 1
          if (kind === 'directory') {
            nextLevel.push({
              directory: path.join(directory, entry.name),
              relativeParent: relativePath,
              ignored,
            })
          }
        }
        childrenByParent.set(relativeParent.replaceAll(path.sep, '/'), children)
        if (truncated) break
      }
      if (truncated) break
      level = nextLevel
    }

    // The renderer expects depth-first order: each folder followed by its subtree.
    const emit = (parentRel: string) => {
      for (const child of childrenByParent.get(parentRel) ?? []) {
        files.push(child)
        if (child.kind === 'directory') emit(child.relativePath)
      }
    }
    emit('')
    return { files, truncated }
  }

  const status = async (): Promise<DesktopWorkspaceStatus> => {
    if (!root) throw new Error('Desktop workspace is not initialized.')
    const scanned = await scanFilesForRoot(root)
    return {
      projectId: activeProjectId,
      root,
      displayName: path.basename(root) || root,
      projects: projects.map((project) => ({
        ...project,
        displayName: path.basename(project.root) || project.root,
      })),
      ...scanned,
      preview:
        previewFailure ??
        (options.previews.status(
          'desktop-local',
          activeProjectId
        ) as DesktopWorkspacePreviewStatus),
    }
  }

  const publish = async () => {
    const next = await status()
    options.onChange?.(next)
    return next
  }

  return {
    initialize: () =>
      serialize(async () => {
        const stored = await persistedCatalog()
        const candidates = stored?.projects ?? [
          { projectId: 'local-workspace', root: options.initialRoot },
        ]
        const canonicalProjects: DesktopProjectEntry[] = []
        for (const candidate of candidates) {
          const canonical = await existingProjectRoot(candidate)
          if (!canonicalProjects.some((entry) => entry.root === canonical)) {
            canonicalProjects.push({
              projectId: candidate.projectId,
              root: canonical,
            })
          }
        }
        projects = canonicalProjects
        activeProjectId = projects.some(
          (project) => project.projectId === stored?.activeProjectId
        )
          ? stored!.activeProjectId
          : projects[0]!.projectId
        root = projects.find(
          (project) => project.projectId === activeProjectId
        )!.root
        return {
          activeRoot: root,
          projects: projects.map((project) => ({ ...project })),
        }
      }),
    catalog: () => projects.map((project) => ({ ...project })),
    getStatus: () => serialize(status),
    refresh: () => serialize(publish),
    /**
     * Lists a folder as a project (if absent) without changing the active one.
     * The runtime learns of it at its next configuration; until then threads
     * there carry the root as `cwd` (main's withProjectCwd).
     */
    ensureProject: (candidateRoot: string) =>
      serialize(async () => {
        const nextRoot = await canonicalDirectory(candidateRoot)
        const existing = projects.find((project) => project.root === nextRoot)
        if (existing) return existing.projectId
        const projectId = projectIdForRoot(nextRoot)
        projects = [...projects, { projectId, root: nextRoot }]
        await persistCatalog()
        await publish()
        return projectId
      }),
    select: (projectId: string) =>
      serialize(async () => {
        const selected = projects.find(
          (project) => project.projectId === projectId
        )
        if (!selected) throw new Error('Local project does not exist.')
        activeProjectId = selected.projectId
        root = selected.root
        previewFailure = null
        await persistCatalog()
        return await publish()
      }),
    resolvePathForReveal: async (input?: {
      projectId?: string
      relativePath?: string
    }) => {
      const targetRoot = resolveProjectRoot(input?.projectId)
      return await resolveJailedPath(targetRoot, input?.relativePath ?? '')
    },
    startPreview: () =>
      serialize(async () => {
        previewFailure = null
        try {
          await options.previews.start({
            userId: 'desktop-local',
            projectId: activeProjectId,
            canonicalRoot: root,
          })
        } catch (error) {
          previewFailure = {
            status: 'failed',
            reasonCode:
              error instanceof DesktopLocalPreviewPublicError
                ? error.reasonCode
                : 'launch_failed',
            error:
              error instanceof Error
                ? error.message
                : 'Preview could not be started.',
          }
        }
        return await publish()
      }),
    stopPreview: () =>
      serialize(async () => {
        previewFailure = null
        await options.previews.stop('desktop-local', activeProjectId)
        return await publish()
      }),
    dispose: () =>
      serialize(async () => {
        previewFailure = null
        await options.previews.stopAll()
      }),
  }
}
