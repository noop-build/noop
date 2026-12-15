import { spawn } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export type DesktopLoginBrowser = {
  id: string
  name: string
  appName: string
  executable: string | null
  profileDirectory?: string
}

type KnownBrowser = {
  id: string
  name: string
  appName: string
  appPath: string
  binaryName: string
  localState?: string
}

const MAC_BROWSERS: KnownBrowser[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    appName: 'Google Chrome',
    appPath: '/Applications/Google Chrome.app',
    binaryName: 'Google Chrome',
    localState: path.join(
      'Library',
      'Application Support',
      'Google',
      'Chrome',
      'Local State'
    ),
  },
  {
    id: 'chrome-beta',
    name: 'Google Chrome Beta',
    appName: 'Google Chrome Beta',
    appPath: '/Applications/Google Chrome Beta.app',
    binaryName: 'Google Chrome Beta',
    localState: path.join(
      'Library',
      'Application Support',
      'Google',
      'Chrome Beta',
      'Local State'
    ),
  },
  {
    id: 'arc',
    name: 'Arc',
    appName: 'Arc',
    appPath: '/Applications/Arc.app',
    binaryName: 'Arc',
  },
  {
    id: 'brave',
    name: 'Brave',
    appName: 'Brave Browser',
    appPath: '/Applications/Brave Browser.app',
    binaryName: 'Brave Browser',
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    appName: 'Microsoft Edge',
    appPath: '/Applications/Microsoft Edge.app',
    binaryName: 'Microsoft Edge',
    localState: path.join(
      'Library',
      'Application Support',
      'Microsoft Edge',
      'Local State'
    ),
  },
  {
    id: 'firefox',
    name: 'Firefox',
    appName: 'Firefox',
    appPath: '/Applications/Firefox.app',
    binaryName: 'firefox',
  },
  {
    id: 'safari',
    name: 'Safari',
    appName: 'Safari',
    appPath: '/Applications/Safari.app',
    binaryName: 'Safari',
  },
]

const SKIPPED_CHROMIUM_PROFILES = new Set([
  'Guest Profile',
  'System Profile',
])

export function isHttpsLoginUrl(value: string) {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
  } catch {
    return false
  }
}

export async function listDesktopLoginBrowsers(
  platform = process.platform,
  homePath = os.homedir()
): Promise<DesktopLoginBrowser[]> {
  if (platform !== 'darwin') return []
  const found: DesktopLoginBrowser[] = []
  for (const browser of MAC_BROWSERS) {
    if (!(await pathExists(browser.appPath))) continue
    const executableCandidate = path.join(
      browser.appPath,
      'Contents',
      'MacOS',
      browser.binaryName
    )
    const executable = (await pathExists(executableCandidate))
      ? executableCandidate
      : null
    const profiles = browser.localState
      ? await chromiumProfiles(path.join(homePath, browser.localState))
      : []
    if (profiles.length > 1 && executable) {
      for (const profile of profiles) {
        found.push({
          id: `${browser.id}:${profile.directory}`,
          name: `${browser.name} — ${profile.name}`,
          appName: browser.appName,
          executable,
          profileDirectory: profile.directory,
        })
      }
      continue
    }
    found.push({
      id: browser.id,
      name: browser.name,
      appName: browser.appName,
      executable,
    })
  }
  return found
}

export function openUrlInLoginBrowser(
  url: string,
  browser: DesktopLoginBrowser
) {
  if (!isHttpsLoginUrl(url)) {
    throw new Error('Login URL is invalid.')
  }
  if (browser.executable && browser.profileDirectory) {
    spawnDetached(browser.executable, [
      `--profile-directory=${browser.profileDirectory}`,
      url,
    ])
    return
  }
  spawnDetached('open', ['-na', browser.appName, url])
}

async function chromiumProfiles(localStatePath: string) {
  let source: string
  try {
    source = await readFile(localStatePath, 'utf8')
  } catch {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    return []
  }
  if (!isRecord(parsed) || !isRecord(parsed.profile) || !isRecord(parsed.profile.info_cache)) {
    return []
  }
  const profiles: Array<{ directory: string; name: string }> = []
  for (const [directory, value] of Object.entries(parsed.profile.info_cache)) {
    if (SKIPPED_CHROMIUM_PROFILES.has(directory) || !isRecord(value)) continue
    const name =
      stringValue(value.name) ||
      stringValue(value.gaia_name) ||
      stringValue(value.user_name) ||
      directory
    profiles.push({ directory, name })
  }
  return profiles.sort((left, right) => left.name.localeCompare(right.name))
}

function spawnDetached(command: string, args: string[]) {
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.unref()
}

async function pathExists(filePath: string) {
  try {
    await access(filePath, fsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function stringValue(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}
