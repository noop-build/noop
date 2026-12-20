import { createHash } from 'node:crypto'
import { readFile, readdir, lstat } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { extractFile, listPackage, statFile } from '@electron/asar'
import YAML from 'yaml'

const PLATFORM_CONTRACTS = {
  mac: {
    nodePlatform: 'darwin',
    metadata: 'latest-mac.yml',
    updateExtension: '.zip',
    distributionExtension: '.dmg',
  },
  windows: {
    nodePlatform: 'win32',
    metadata: 'latest.yml',
    updateExtension: '.exe',
    distributionExtension: '.exe',
  },
  linux: {
    nodePlatform: 'linux',
    metadata: 'latest-linux.yml',
    updateExtension: '.appimage',
    distributionExtension: '.appimage',
  },
}

function fail(message) {
  throw new Error(`Desktop release verification failed: ${message}`)
}

function parseArguments(argv) {
  const values = Object.fromEntries(
    argv.filter((argument) => argument !== '--').map((argument) => {
      const separator = argument.indexOf('=')
      if (!argument.startsWith('--') || separator < 3) {
        fail(`invalid argument ${JSON.stringify(argument)}`)
      }
      return [argument.slice(2, separator), argument.slice(separator + 1)]
    })
  )
  const platform = values.platform
  if (!(platform in PLATFORM_CONTRACTS)) {
    fail('--platform must be mac, windows, or linux')
  }
  if (!values['release-dir']) {
    fail('--release-dir is required')
  }
  if (
    values['components-only'] != null &&
    values['components-only'] !== 'true'
  ) {
    fail('--components-only must be true when provided')
  }
  return {
    platform,
    releaseDirectory: path.resolve(values['release-dir']),
    componentsOnly: values['components-only'] === 'true',
  }
}

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${label} must be an object`)
  }
  return value
}

function decodeArtifactName(url) {
  if (typeof url !== 'string' || !url.trim()) {
    fail('update artifact URL must be a non-empty string')
  }
  let decoded
  try {
    decoded = decodeURIComponent(url)
  } catch {
    fail(`invalid encoded artifact path ${JSON.stringify(url)}`)
  }
  if (
    decoded !== path.basename(decoded) ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('\0') ||
    decoded === '.' ||
    decoded === '..'
  ) {
    fail(`unsafe artifact path ${JSON.stringify(url)}`)
  }
  return decoded
}

async function sha512(filePath) {
  return createHash('sha512').update(await readFile(filePath)).digest('base64')
}

async function sha256(filePath) {
  return createHash('sha256').update(await readFile(filePath)).digest('hex')
}

function hasExtension(fileName, extension) {
  return fileName.toLowerCase().endsWith(extension)
}

async function verify() {
  const { platform, releaseDirectory, componentsOnly } = parseArguments(
    process.argv.slice(2)
  )
  const contract = PLATFORM_CONTRACTS[platform]
  const desktopPackage = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8')
  )

  await verifyComponentManifest({
    contract,
    desktopPackage,
    releaseDirectory,
  })
  if (componentsOnly) {
    process.stdout.write(
      `Verified ${platform} Desktop component manifest for ${desktopPackage.version}.\n`
    )
    return
  }

  const verified = await verifyUpdateArtifacts({
    contract,
    desktopPackage,
    releaseDirectory,
  })
  process.stdout.write(
    `Verified ${verified} ${platform} update artifact${verified === 1 ? '' : 's'} and the Desktop component manifest for ${desktopPackage.version}.\n`
  )
}

async function verifyUpdateArtifacts({
  contract,
  desktopPackage,
  releaseDirectory,
}) {
  const metadataPath = path.join(releaseDirectory, contract.metadata)
  const metadata = requireObject(
    YAML.parse(await readFile(metadataPath, 'utf8'), {
      maxAliasCount: 0,
      strict: true,
      uniqueKeys: true,
    }),
    contract.metadata
  )

  if (metadata.version !== desktopPackage.version) {
    fail(
      `${contract.metadata} version ${JSON.stringify(metadata.version)} does not match package version ${desktopPackage.version}`
    )
  }
  if (!Array.isArray(metadata.files) || metadata.files.length === 0) {
    fail(`${contract.metadata} must list update files`)
  }

  const verified = []
  const seen = new Set()
  for (const rawFile of metadata.files) {
    const file = requireObject(rawFile, 'update file entry')
    const fileName = decodeArtifactName(file.url)
    if (seen.has(fileName)) fail(`duplicate update artifact ${fileName}`)
    seen.add(fileName)

    if (typeof file.sha512 !== 'string' || !file.sha512.trim()) {
      fail(`${fileName} has no SHA-512 digest`)
    }
    const artifactPath = path.join(releaseDirectory, fileName)
    const artifactStat = await lstat(artifactPath)
    if (!artifactStat.isFile() || artifactStat.isSymbolicLink()) {
      fail(`${fileName} is not a regular release file`)
    }
    if (file.size != null && file.size !== artifactStat.size) {
      fail(`${fileName} size does not match metadata`)
    }
    if ((await sha512(artifactPath)) !== file.sha512) {
      fail(`${fileName} SHA-512 mismatch`)
    }
    verified.push({ fileName, sha512: file.sha512 })
  }

  if (!verified.some(({ fileName }) => hasExtension(fileName, contract.updateExtension))) {
    fail(`${contract.metadata} has no ${contract.updateExtension} update artifact`)
  }

  if (metadata.path != null || metadata.sha512 != null) {
    const primaryName = decodeArtifactName(metadata.path)
    const primary = verified.find(({ fileName }) => fileName === primaryName)
    if (!primary || primary.sha512 !== metadata.sha512) {
      fail('legacy primary artifact metadata does not match the files list')
    }
  }

  const releaseFiles = await readdir(releaseDirectory, { withFileTypes: true })
  if (
    !releaseFiles.some(
      (entry) =>
        entry.isFile() && hasExtension(entry.name, contract.distributionExtension)
    )
  ) {
    fail(`release has no ${contract.distributionExtension} distribution artifact`)
  }

  return verified.length
}

async function verifyComponentManifest({
  contract,
  desktopPackage,
  releaseDirectory,
}) {
  const manifests = await findNamedFiles(
    releaseDirectory,
    'release-manifest.json'
  )
  if (manifests.length !== 1) {
    fail(`release must contain exactly one packaged release-manifest.json`)
  }
  const manifestPath = manifests[0]
  const manifest = requireObject(
    JSON.parse(await readFile(manifestPath, 'utf8')),
    'release-manifest.json'
  )
  const application = requireObject(manifest.application, 'application')
  if (manifest.schema !== 'noop.desktop-release' || manifest.version !== 1) {
    fail('release-manifest.json schema is unsupported')
  }
  if (
    application.package !== desktopPackage.name ||
    application.version !== desktopPackage.version ||
    application.platform !== contract.nodePlatform ||
    typeof application.arch !== 'string' ||
    !application.arch
  ) {
    fail('release-manifest.json application identity does not match the build')
  }

  const expectedPackages = await workspaceRuntimePackages()
  const packages = requireObject(manifest.packages, 'packages')
  if (JSON.stringify(packages) !== JSON.stringify(expectedPackages)) {
    fail('release-manifest.json runtime package versions do not match the workspace')
  }

  const components = requireObject(manifest.components, 'components')
  const desktopApplication = requireObject(
    components.desktopApplication,
    'desktopApplication'
  )
  const localRuntime = requireObject(components.localRuntime, 'localRuntime')
  const resourcesDirectory = path.dirname(manifestPath)
  const asarPath = path.join(resourcesDirectory, 'app.asar')
  // Memory runs this binary (aiMemoryBinaryPath); electron-builder copies it per platform.
  const aiMemoryBinary = path.join(
    resourcesDirectory,
    'ai-memory',
    contract.nodePlatform === 'win32' ? 'ai-memory.exe' : 'ai-memory'
  )
  if (!(await lstat(aiMemoryBinary).catch(() => null))?.isFile()) {
    fail(`packaged resources are missing ${path.relative(releaseDirectory, aiMemoryBinary)}`)
  }
  // Desktop starts the `noop app-server` daemon from this bundle.
  if (
    !listPackage(asarPath).some(
      (entry) => entry.replaceAll('\\', '/').replace(/^\//, '') === 'dist/app-server/noop.mjs'
    )
  ) {
    fail('app.asar is missing dist/app-server/noop.mjs (the noop app-server bundle)')
  }
  const expectedDesktopSha = sha256AsarTree(asarPath, 'dist')
  const expectedRuntimeSha = sha256AsarTree(
    asarPath,
    'dist/app-server'
  )
  if (
    desktopApplication.path !== 'app.asar:/dist' ||
    desktopApplication.sha256 !== expectedDesktopSha ||
    localRuntime.path !== 'app.asar:/dist/app-server' ||
    localRuntime.sha256 !== expectedRuntimeSha
  ) {
    fail('release-manifest.json application or runtime bundle checksum is stale')
  }
}

async function workspaceRuntimePackages() {
  const packageNames = [
    'agent-protocol',
    'agent-runtime-contracts',
    'app-server',
    'orchestration-worker',
    'unified-agent-runtime',
    'unified-chat-ui',
    'local-runtime-host',
  ]
  const workspaceRoot = fileURLToPath(new URL('../../..', import.meta.url))
  return Object.fromEntries(
    await Promise.all(
      packageNames.map(async (name) => {
        const packageJson = JSON.parse(
          await readFile(
            path.join(workspaceRoot, 'packages', name, 'package.json'),
            'utf8'
          )
        )
        return [packageJson.name, packageJson.version]
      })
    )
  )
}

async function findNamedFiles(root, targetName) {
  const found = []
  const visit = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const candidate = path.join(directory, entry.name)
      if (entry.isDirectory()) await visit(candidate)
      else if (entry.isFile() && entry.name === targetName) found.push(candidate)
    }
  }
  await visit(root)
  return found
}

function sha256AsarTree(archivePath, treePath) {
  const normalizedTreePath = treePath.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
  const archiveEntries = listPackage(archivePath)
  const files = archiveEntries
    .map((entry) => ({
      archivePath: entry.replace(/^[/\\]/, ''),
      normalizedPath: entry.replaceAll('\\', '/').replace(/^\//, ''),
    }))
    .filter(({ normalizedPath }) =>
      normalizedPath.startsWith(`${normalizedTreePath}/`)
    )
    .flatMap((entry) => {
      const metadata = statFile(archivePath, entry.archivePath)
      if ('files' in metadata) return []
      if ('link' in metadata) {
        fail(
          `release component contains unsupported link ${entry.normalizedPath}`
        )
      }
      return [entry]
    })
    .sort((left, right) =>
      left.normalizedPath.localeCompare(right.normalizedPath)
    )
  if (files.length === 0) {
    fail(`release component tree ${treePath} is missing from app.asar`)
  }
  const digest = createHash('sha256')
  for (const archiveEntry of files) {
    const relativePath = archiveEntry.normalizedPath.slice(
      normalizedTreePath.length + 1
    )
    digest.update(relativePath)
    digest.update('\0')
    digest.update(extractFile(archivePath, archiveEntry.archivePath))
    digest.update('\0')
  }
  return digest.digest('hex')
}

verify().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
