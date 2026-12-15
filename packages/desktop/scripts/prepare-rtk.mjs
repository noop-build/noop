// Ship the Apache-2.0 build, including its LICENSE. No download or global hook setup at runtime.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const version = '1.3.0'
const targets = {
  'darwin-arm64': ['aarch64-apple-darwin.tar.gz', 'a6c8188d84e0f412418748febb2fe9ae819bf79974d7822384b072a7f9de10fc'],
  'darwin-x64': ['x86_64-apple-darwin.tar.gz', 'ba587b28643cdb883985b9546a8c919ca115f443c18d423549276f3211ae9fcb'],
  'linux-x64': ['x86_64-unknown-linux-musl.tar.gz', 'e24a74d05cc66fe7e4eaa31421198314bbb68ad434570141808c58ee2bf4035a'],
  'win32-x64': ['x86_64-pc-windows-msvc.zip', 'dafffdafcaf7213a5ce125e5d1ffe17207ce93bbb7b69214199b0bef11dc1341'],
}
const platform = `${process.platform}-${process.arch}`
const target = targets[platform]
if (!target) throw new Error(`No RTK release configured for ${platform}`)
const [archive, sha256] = target
const url = `https://github.com/rtk-ai/rtk/releases/download/v${version}/rtk-oss-${archive}`
const response = await fetch(url)
if (!response.ok) throw new Error(`RTK download failed: HTTP ${response.status} for ${url}`)
const input = Buffer.from(await response.arrayBuffer())
if (createHash('sha256').update(input).digest('hex') !== sha256) throw new Error(`RTK checksum mismatch for ${url}`)

const cwd = fileURLToPath(new URL('../build/rtk/', import.meta.url))
await mkdir(cwd, { recursive: true })
// Windows ships bsdtar, which also reads ZIP archives.
execFileSync('tar', [process.platform === 'win32' ? '-xf' : '-xzf', '-'], { cwd, input })
