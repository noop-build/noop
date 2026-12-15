import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(scriptDirectory, '..')
const workspaceRoot = path.resolve(desktopRoot, '../..')
const outputPath = path.join(desktopRoot, 'build', 'release-manifest.json')
// The `noop` CLI + app-server daemon bundle (scripts/build-app-server.mjs).
const runtimeDist = path.join(desktopRoot, 'dist', 'app-server')
const packageNames = [
  'agent-protocol',
  'runtime-protocol',
  'agent-runtime-contracts',
  'app-server',
  'orchestration-worker',
  'codex-agent-driver',
  'opencode-agent-driver',
  'unified-agent-runtime',
  'unified-chat-ui',
  'local-runtime-host',
]

const packages = Object.fromEntries(
  await Promise.all(
    packageNames.map(async (name) => {
      const packageJson = await readJson(
        path.join(workspaceRoot, 'packages', name, 'package.json')
      )
      return [packageJson.name, packageJson.version]
    })
  )
)
const desktopPackage = await readJson(path.join(desktopRoot, 'package.json'))

const manifest = {
  schema: 'noop.desktop-release',
  version: 1,
  application: {
    package: desktopPackage.name,
    version: desktopPackage.version,
    platform: process.platform,
    arch: process.arch,
  },
  packages,
  components: {
    desktopApplication: {
      path: 'app.asar:/dist',
      sha256: await sha256Tree(path.join(desktopRoot, 'dist')),
    },
    localRuntime: {
      path: 'app.asar:/dist/app-server',
      sha256: await sha256Tree(runtimeDist),
    },
  },
}

await mkdir(path.dirname(outputPath), { recursive: true })
await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'))
}

async function sha256Tree(root) {
  // Same order as verify-release-artifacts.mjs, which sorts full paths.
  const files = (await collectFiles(root)).sort((left, right) =>
    left.localeCompare(right)
  )
  const digest = createHash('sha256')
  for (const relativePath of files) {
    digest.update(relativePath)
    digest.update('\0')
    digest.update(await readFile(path.join(root, relativePath)))
    digest.update('\0')
  }
  return digest.digest('hex')
}

async function collectFiles(root, relativeDirectory = '') {
  const directory = path.join(root, relativeDirectory)
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relativePath = path.join(relativeDirectory, entry.name)
    if (entry.isDirectory()) files.push(...(await collectFiles(root, relativePath)))
    else if (entry.isFile()) files.push(relativePath.replaceAll(path.sep, '/'))
    else throw new Error(`Release component contains unsupported entry: ${relativePath}`)
  }
  return files
}
