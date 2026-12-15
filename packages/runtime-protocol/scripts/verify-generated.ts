import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(scriptDirectory, '..')
const generatedDirectory = path.join(packageRoot, 'src/generated')
const before = new Map(
  fs.existsSync(generatedDirectory)
    ? fs
        .readdirSync(generatedDirectory)
        .map((file) => [
          file,
          fs.readFileSync(path.join(generatedDirectory, file), 'utf8'),
        ])
    : []
)

execFileSync(
  process.execPath,
  ['--experimental-strip-types', 'scripts/generate-runtime-protocol.ts'],
  {
    cwd: packageRoot,
    stdio: 'pipe',
  }
)

const changed = fs
  .readdirSync(generatedDirectory)
  .filter(
    (file) =>
      before.get(file) !== fs.readFileSync(path.join(generatedDirectory, file), 'utf8')
  )

if (changed.length > 0) {
  throw new Error(
    `Generated Runtime Protocol artifacts are stale: ${changed.join(', ')}\n`
  )
}
