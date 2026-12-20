import { execFile } from 'node:child_process'
import { access, cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

/**
 * Noop's calls into the ai-memory binary: `init` for the data directory.
 * Noop never runs `setup`/`uninstall`, which write into the user's harness
 * config; it injects the hooks at launch instead (hooks.ts). Noop runs the
 * ai-memory server itself (server.ts), never a LaunchAgent.
 */

export const AI_MEMORY_DEFAULT_SERVER_URL = 'http://127.0.0.1:49374'

/** The binary's file name: cargo adds `.exe` on Windows. */
function aiMemoryBinaryName(platform: NodeJS.Platform) {
  return platform === 'win32' ? 'ai-memory.exe' : 'ai-memory'
}

/** The binary built from `vendor/ai-memory` in dev; shipped in the app's resources when packaged. */
export function aiMemoryBinaryPath(input: {
  packaged: boolean
  resourcesPath: string
  repoRoot: string
  platform?: NodeJS.Platform
}) {
  const name = aiMemoryBinaryName(input.platform ?? process.platform)
  return input.packaged
    ? path.join(input.resourcesPath, 'ai-memory', name)
    : path.join(input.repoRoot, 'vendor', 'ai-memory', 'target', 'release', name)
}

/**
 * Where dev runs install the binary: `<appData>/Noop/ai-memory`
 * (`~/Library/Application Support/Noop/ai-memory` on macOS). Every hook
 * command names the binary path, and a dev
 * checkout usually sits under ~/Desktop or ~/Documents, which macOS keeps
 * from background processes. This directory is outside those folders and
 * shared by every NOOP_HOME profile.
 */
export function aiMemoryDevInstallDir(appDataDir: string) {
  return path.join(appDataDir, 'Noop', 'ai-memory')
}

/**
 * Copies the dev build (binary, its build stamp, and the sibling `hooks/`
 * bundle `setup` looks for next to the binary) into `targetDir`, when the
 * build stamp differs from the installed one. The binary is replaced by a
 * rename, so a server still running the old file is not disturbed. Returns
 * the installed binary path. When the dev build is missing (the checkout
 * moved, or the submodule was never built) an already installed binary is
 * returned as it is, so turning memory off still works.
 */
export async function installAiMemoryDevBuild(input: { repoRoot: string; targetDir: string; platform?: NodeJS.Platform }) {
  const name = aiMemoryBinaryName(input.platform ?? process.platform)
  const submodule = path.join(input.repoRoot, 'vendor', 'ai-memory')
  const sourceBinary = path.join(submodule, 'target', 'release', name)
  const targetBinary = path.join(input.targetDir, name)
  const stamp = 'ai-memory.noop-commit'
  const built = await readStamp(`${sourceBinary}.noop-commit`)
  const installed = await readStamp(path.join(input.targetDir, stamp))
  const installedBinaryExists = await fileExists(targetBinary)
  if (built !== null && installed === built && installedBinaryExists) return targetBinary
  if (built === null || !(await fileExists(sourceBinary))) {
    if (installedBinaryExists) return targetBinary
    throw new Error(
      `The ai-memory dev build is missing at ${sourceBinary}; build the submodule with \`node packages/desktop/scripts/build-ai-memory.mjs\` from the repository root.`
    )
  }
  await cp(sourceBinary, `${targetBinary}.tmp`, { force: true })
  await rename(`${targetBinary}.tmp`, targetBinary)
  await rm(path.join(input.targetDir, 'hooks'), { recursive: true, force: true })
  await cp(path.join(submodule, 'hooks'), path.join(input.targetDir, 'hooks'), { recursive: true })
  await cp(`${sourceBinary}.noop-commit`, path.join(input.targetDir, stamp), { force: true })
  return targetBinary
}

export type AiMemoryCommand = { args: string[]; env: Record<string, string> }

export type AiMemoryRunner = (
  binary: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string
) => Promise<{ stdout: string; stderr: string }>

const execFileAsync = promisify(execFile)

export const runAiMemoryProcess: AiMemoryRunner = async (binary, args, env, cwd) => {
  try {
    return await execFileAsync(binary, args, { env, cwd, maxBuffer: 16 * 1024 * 1024 })
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; message?: string }
    const output = `${failed.stderr ?? ''}\n${failed.stdout ?? ''}`.trim()
    throw new Error(`ai-memory ${args[0]} failed: ${tail(output || failed.message || String(error))}`)
  }
}

export async function runAiMemoryCommands(
  binary: string,
  commands: readonly AiMemoryCommand[],
  run: AiMemoryRunner = runAiMemoryProcess
) {
  for (const command of commands) {
    await run(binary, command.args, { ...process.env, ...command.env })
  }
}

/**
 * ai-memory's skills, kept in a Noop-owned directory (never the user's
 * homes): `install-skills --scope project --agent both` writes the same
 * files setup puts in `~/.claude/skills` and `~/.agents/skills`, under
 * `<dir>/.claude/skills` and `<dir>/.agents/skills`. `<dir>/.claude` gets a
 * plugin manifest so Claude loads it as a local plugin; Codex takes
 * `<dir>/.agents/skills` as an extra skills root.
 */
export function aiMemorySkillPaths(dir: string) {
  return { claudePlugin: path.join(dir, '.claude'), codexSkillsRoot: path.join(dir, '.agents', 'skills') }
}

export async function installAiMemorySkills(binary: string, dir: string, run: AiMemoryRunner = runAiMemoryProcess) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await run(binary, ['install-skills', '--scope', 'project', '--agent', 'both'], process.env, dir)
  const manifest = path.join(aiMemorySkillPaths(dir).claudePlugin, '.claude-plugin', 'plugin.json')
  await mkdir(path.dirname(manifest), { recursive: true })
  await writeFile(manifest, `${JSON.stringify({ name: 'ai-memory', description: 'ai-memory skills' }, null, 2)}\n`)
}

/** True when the server answers `GET /healthz` with `{"status":"ok"}`. */
export async function checkAiMemoryHealth(
  serverUrl = process.env.AI_MEMORY_SERVER_URL?.trim() || AI_MEMORY_DEFAULT_SERVER_URL,
  fetchFn: typeof fetch = fetch
) {
  try {
    const response = await fetchFn(new URL('/healthz', serverUrl))
    if (!response.ok) return false
    const body = (await response.json()) as { status?: unknown }
    return body.status === 'ok'
  } catch {
    return false
  }
}

/** The stamp's text, or null when the file does not exist. */
async function readStamp(file: string) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function fileExists(file: string) {
  try {
    await access(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function tail(text: string) {
  return text.length > 2_000 ? `…${text.slice(-2_000)}` : text
}
