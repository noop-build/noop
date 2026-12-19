// Builds the ai-memory binary from the vendor/ai-memory submodule
// (docs/design/memory-ai-memory.md §6). Records the built submodule commit,
// plus a hash of any uncommitted local patch in the submodule, next to the
// binary and does nothing when that stamp is unchanged and the binary exists.
// The stamp also tells the app's dev install (installAiMemoryDevBuild) to
// copy the new binary. Needs the Rust toolchain named in the submodule's
// rust-toolchain.toml (rustup selects it).
//
//   node packages/desktop/scripts/build-ai-memory.mjs

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const submodule = join(repoRoot, 'vendor', 'ai-memory')
const binary = join(submodule, 'target', 'release', process.platform === 'win32' ? 'ai-memory.exe' : 'ai-memory')
const stamp = `${binary}.noop-commit`

const head = execFileSync('git', ['-C', submodule, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const patch = execFileSync('git', ['-C', submodule, 'diff', 'HEAD'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const commit = patch ? `${head}+patch-${createHash('sha256').update(patch).digest('hex').slice(0, 12)}` : head
const built = existsSync(stamp) ? readFileSync(stamp, 'utf8').trim() : null

if (built === commit && existsSync(binary)) {
  console.log(`ai-memory ${commit.slice(0, 12)} is already built: ${binary}`)
} else {
  console.log(`Building ai-memory ${commit.slice(0, 12)} (cargo build --release)…`)
  execFileSync('cargo', ['build', '--release', '--locked', '-p', 'ai-memory-cli', '--bin', 'ai-memory'], {
    cwd: submodule,
    stdio: 'inherit',
  })
  writeFileSync(stamp, `${commit}\n`)
  console.log(`Built ${binary}`)
}
