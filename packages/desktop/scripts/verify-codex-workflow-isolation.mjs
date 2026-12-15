import { execFileSync, spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const desktopRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)
// The Codex CLI installed on this machine; Noop Desktop ships none of its own.
const binary =
  process.env.NOOP_DESKTOP_CODEX_BINARY?.trim() ||
  execFileSync('which', ['codex'], { encoding: 'utf8' }).trim()
const sourceUserSkillsRoot = path.join(os.homedir(), '.agents', 'skills')

function isWithin(candidate, root) {
  const relative = path.relative(root, candidate)
  return relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

async function canonicalPath(candidate) {
  try {
    return await realpath(candidate)
  } catch {
    return path.resolve(candidate)
  }
}

function safeChildEnv(home) {
  const env = { ...process.env, CODEX_HOME: home }
  for (const key of Object.keys(env)) {
    if (/(API_KEY|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)/i.test(key)) {
      delete env[key]
    }
  }
  return env
}

function requestError(method, code) {
  const error = new Error(`${method} request failed`)
  error.method = method
  error.code = code
  return error
}

function createClient(home) {
  const child = spawn(binary, ['app-server'], {
    env: safeChildEnv(home),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = new Map()
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let sequence = 0

  child.stderr.on('data', () => {})
  const rejectPending = (code) => {
    for (const [id, waiter] of pending) {
      pending.delete(id)
      clearTimeout(waiter.timer)
      waiter.reject(requestError(waiter.method, code))
    }
  }
  lines.on('line', (line) => {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.id === undefined || !pending.has(message.id)) return
    const waiter = pending.get(message.id)
    pending.delete(message.id)
    clearTimeout(waiter.timer)
    if (message.error) {
      const code = ['number', 'string'].includes(typeof message.error.code)
        ? message.error.code
        : 'unknown'
      waiter.reject(requestError(waiter.method, code))
    } else {
      waiter.resolve(message.result)
    }
  })
  lines.on('close', () => rejectPending('stream_closed'))
  child.on('error', () => rejectPending('process_error'))

  return {
    child,
    request(method, params) {
      const id = ++sequence
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(requestError(method, 'timeout'))
        }, 30_000)
        pending.set(id, { method, resolve, reject, timer })
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
      })
    },
    async stop() {
      if (child.exitCode !== null) return
      await new Promise((resolve) => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          resolve()
        }
        child.once('exit', finish)
        child.stdin.end()
        setTimeout(() => {
          if (settled) return
          child.kill('SIGTERM')
          setTimeout(finish, 1_000).unref()
        }, 2_000).unref()
      })
    },
  }
}

async function fileExists(file) {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

async function main() {
  if (!(await fileExists(binary))) {
    throw new Error(`Codex binary is missing: ${binary}`)
  }

  const root = await mkdtemp('/tmp/noop-m0-skills-')
  const home = path.join(root, 'codex-home')
  const project = path.join(root, 'project')
  await mkdir(home, { recursive: true, mode: 0o700 })
  await mkdir(project, { recursive: true, mode: 0o700 })
  await writeFile(
    path.join(home, 'config.toml'),
    'cli_auth_credentials_store = "ephemeral"\n',
    { mode: 0o600 }
  )

  const [canonicalHome, canonicalProject, canonicalSourceUserRoot] =
    await Promise.all([
      canonicalPath(home),
      canonicalPath(project),
      canonicalPath(sourceUserSkillsRoot),
    ])
  const client = createClient(home)
  let response
  let failure
  try {
    await client.request('initialize', {
      clientInfo: { name: 'noop_m0_isolation_verifier', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    client.child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n')
    response = await client.request('skills/list', {
      cwds: [project],
      forceReload: true,
    })
  } catch (error) {
    failure = error
  } finally {
    await client.stop()
  }

  const entry = response?.data?.[0]
  if (!failure && (!Array.isArray(response?.data) || response.data.length === 0)) {
    failure = requestError('skills/list', 'invalid_response')
  }
  if (!failure && (!entry || !Array.isArray(entry.skills) || !Array.isArray(entry.errors))) {
    failure = requestError('skills/list', 'invalid_entry')
  }
  if (!failure && entry.errors.length > 0) {
    failure = requestError('skills/list', 'entry_errors')
  }
  const rawSkills = Array.isArray(entry?.skills) ? entry.skills : []
  const skills = await Promise.all(rawSkills.map(async (skill) => {
    const skillPath = await canonicalPath(skill.path)
    const inAccountHome = isWithin(skillPath, canonicalHome)
    const inProject = isWithin(skillPath, canonicalProject)
    const inSourceUserRoot = isWithin(skillPath, canonicalSourceUserRoot)
    return {
      name: skill.name,
      scope: skill.scope,
      path: skill.path,
      enabled: skill.enabled,
      provenance: inSourceUserRoot
        ? 'source-user-root'
        : inAccountHome
          ? 'account-home'
          : inProject
            ? 'project'
            : 'other-user-root',
    }
  }))
  const inheritedSourceUserSkills = skills.filter(
    (skill) => skill.provenance === 'source-user-root'
  )
  const foreignUserSkills = skills.filter(
    (skill) => skill.scope === 'user' && skill.provenance === 'other-user-root'
  )
  const violations = [...inheritedSourceUserSkills, ...foreignUserSkills]
    .filter((skill, index, all) => all.findIndex(
      (candidate) => candidate.path === skill.path
    ) === index)
  const authFile = path.join(home, 'auth.json')
  const report = {
    status: failure
      ? 'error'
      : violations.length === 0
        ? 'passed'
        : 'native-blocked',
    binary,
    sourceUserSkillsRoot,
    temporaryCodexHome: home,
    project,
    protocol: ['initialize', 'skills/list'],
    entryErrors: entry?.errors ?? [],
    counts: {
      total: skills.length,
      byScope: skills.reduce((counts, skill) => {
        counts[skill.scope] = (counts[skill.scope] ?? 0) + 1
        return counts
      }, {}),
      inheritedSourceUser: inheritedSourceUserSkills.length,
      foreignUser: foreignUserSkills.length,
    },
    skills,
    assertions: {
      noInheritedSourceUserSkills: inheritedSourceUserSkills.length === 0,
      noForeignUserSkills: foreignUserSkills.length === 0,
      noAuthFileCreated: !(await fileExists(authFile)),
    },
    failure: failure
      ? { method: failure.method ?? null, code: failure.code ?? 'verifier_error' }
      : null,
    blocker: violations.length > 0
      ? 'Native Codex discovers a user Skills root outside CODEX_HOME; SK-1 is not satisfied.'
      : null,
  }
  await writeFile(
    path.join(root, 'report.json'),
    JSON.stringify(report, null, 2) + '\n',
    { mode: 0o600 }
  )
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  if (report.status !== 'passed') process.exitCode = 1
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
})
