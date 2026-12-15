// Writes and checks latest.json for the R2 release directory served at
// https://downloads.noop.build/noop/desktop (.github/workflows/desktop-release.yml).
// The download pages read latest.json, so its shape is a fixed contract.
//
//   node desktop-release-latest.mjs write <release-dir> <version>
//   node desktop-release-latest.mjs check <release-dir> <version>

import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const BASE_URL = 'https://downloads.noop.build/noop/desktop'

// Names come from the artifactName in scripts/package-oss-release.mjs.
const installers = (version) => ({
  'mac-arm64': `Noop-${version}-oss-mac-arm64.dmg`,
  'mac-x64': `Noop-${version}-oss-mac-x64.dmg`,
  'windows-x64': `Noop-${version}-oss-win-x64.exe`,
  'linux-x64': `Noop-${version}-oss-linux-x86_64.AppImage`,
})

const [command, releaseDir, version] = process.argv.slice(2)
if (!['write', 'check'].includes(command) || !releaseDir || !version) {
  throw new Error('Usage: desktop-release-latest.mjs write|check <release-dir> <version>')
}

if (command === 'write') {
  const platforms = {}
  for (const [platform, file] of Object.entries(installers(version))) {
    const filePath = path.join(releaseDir, file)
    platforms[platform] = {
      url: `${BASE_URL}/${file}`,
      size: statSync(filePath).size,
      sha256: createHash('sha256').update(readFileSync(filePath)).digest('hex'),
    }
  }
  const releaseDate = new Date().toISOString().slice(0, 10)
  writeFileSync(
    path.join(releaseDir, 'latest.json'),
    `${JSON.stringify({ version, releaseDate, platforms }, null, 2)}\n`
  )
  console.log(`Wrote latest.json for ${version}.`)
} else {
  let live = null
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    const response = await fetch(`${BASE_URL}/latest.json`, { cache: 'no-store' })
    live = response.ok ? (await response.json()).version : `HTTP ${response.status}`
    if (live === version) break
    if (attempt === 12) {
      throw new Error(`${BASE_URL}/latest.json reports ${live}, not ${version}.`)
    }
    await new Promise((resolve) => setTimeout(resolve, 5000))
  }
  for (const file of Object.values(installers(version))) {
    const expected = String(statSync(path.join(releaseDir, file)).size)
    const response = await fetch(`${BASE_URL}/${file}`, { method: 'HEAD' })
    const got = `${response.status} ${response.headers.get('content-length')}`
    if (got !== `200 ${expected}`) {
      throw new Error(`${BASE_URL}/${file} answered '${got}', expected '200 ${expected}'.`)
    }
  }
  console.log(`${BASE_URL}/latest.json reports ${version} and all installers are served.`)
}
