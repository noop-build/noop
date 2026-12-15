#!/usr/bin/env node
// Downloads the latest Noop Desktop build for this machine, checks its
// SHA-256 against the release manifest, and opens the installer.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, mkdir, rename } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const LATEST_URL = 'https://downloads.noop.build/noop/desktop/latest.json'
const DOWNLOAD_PAGE = 'https://noop.build/download'

const PLATFORM_KEYS = {
  'darwin-arm64': 'mac-arm64',
  'darwin-x64': 'mac-x64',
  'win32-x64': 'windows-x64',
  'linux-x64': 'linux-x64',
}

function fail(message) {
  console.error(`noop-bot: ${message}`)
  process.exit(1)
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: noop-bot\n\nDownloads and opens the latest Noop Desktop installer for this machine.')
  process.exit(0)
}

const key = PLATFORM_KEYS[`${process.platform}-${process.arch}`]
if (!key) fail(`no build for ${process.platform} ${process.arch}. See ${DOWNLOAD_PAGE}`)

const manifestResponse = await fetch(LATEST_URL)
if (!manifestResponse.ok) fail(`${LATEST_URL} returned ${manifestResponse.status}`)
const { version, platforms } = await manifestResponse.json()
const build = platforms?.[key]
if (!build) fail(`release ${version} has no ${key} build. See ${DOWNLOAD_PAGE}`)

const fileName = path.basename(new URL(build.url).pathname)
// Linux has no installer: the AppImage is the app, so keep it somewhere stable.
const targetDir =
  process.platform === 'linux' ? path.join(os.homedir(), '.local', 'bin') : path.join(os.homedir(), 'Downloads')
await mkdir(targetDir, { recursive: true })
const target = path.join(targetDir, process.platform === 'linux' ? 'Noop.AppImage' : fileName)
const partial = `${target}.download`

console.log(`Downloading Noop ${version} (${Math.round(build.size / 1e6)} MB)`)
const response = await fetch(build.url)
if (!response.ok || !response.body) fail(`${build.url} returned ${response.status}`)

const hash = createHash('sha256')
let received = 0
let shown = -1
const progress = new Transform({
  transform(chunk, _encoding, callback) {
    hash.update(chunk)
    received += chunk.length
    const percent = Math.floor((received / build.size) * 100)
    if (process.stdout.isTTY && percent !== shown) {
      shown = percent
      process.stdout.write(`\r${percent}%`)
    }
    callback(null, chunk)
  },
})
await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(partial))
if (process.stdout.isTTY) process.stdout.write('\n')

if (hash.digest('hex') !== build.sha256) {
  fail(`the download does not match the published SHA-256. It was left at ${partial} and not opened.`)
}
await rename(partial, target)

if (process.platform === 'linux') {
  await chmod(target, 0o755)
  console.log(`Saved ${target}. Run it to start Noop.`)
} else {
  const opener = process.platform === 'darwin' ? ['open', [target]] : ['cmd', ['/c', 'start', '', target]]
  spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' }).unref()
  console.log(`Saved ${target} and opened the installer.`)
  if (process.platform === 'darwin') {
    console.log(
      'Drag Noop to Applications. Noop is not signed with an Apple Developer ID yet: the first time you open it, choose "Open Anyway" in System Settings > Privacy & Security.',
    )
  }
}
