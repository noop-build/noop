import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const desktopRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)
const sourcePath = path.join(desktopRoot, '.env.production')
const outputPath = path.join(desktopRoot, 'build', 'config', '.env.production')

function fail(message) {
  throw new Error(`Desktop package environment failed: ${message}`)
}

function validateOriginUrl(value, label) {
  let url
  try {
    url = new URL(value)
  } catch {
    fail(`${label} must be a valid absolute URL`)
  }
  if (url.protocol !== 'https:') {
    fail(`${label} must use HTTPS`)
  }
  if (
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    fail(`${label} must be an origin without credentials or a path`)
  }
  return url.origin
}

const fileEnv = fs.existsSync(sourcePath)
  ? parseEnv(fs.readFileSync(sourcePath, 'utf8'))
  : {}
const authServiceUrl = validateOriginUrl(
  fileEnv.AUTH_SERVICE_URL || process.env.AUTH_SERVICE_URL || '',
  'AUTH_SERVICE_URL'
)
const rawLoginEnabled =
  process.env.NOOP_DESKTOP_LOGIN_ENABLED ||
  fileEnv.NOOP_DESKTOP_LOGIN_ENABLED ||
  'false'
if (rawLoginEnabled !== 'true' && rawLoginEnabled !== 'false') {
  fail('NOOP_DESKTOP_LOGIN_ENABLED must be true or false')
}
const loginEnabled = rawLoginEnabled === 'true'
const configuredBffUrl = fileEnv.BFF_URL || process.env.BFF_URL || ''
const productBffUrl = loginEnabled
  ? validateOriginUrl(configuredBffUrl, 'BFF_URL')
  : configuredBffUrl
    ? validateOriginUrl(configuredBffUrl, 'BFF_URL')
    : ''

fs.mkdirSync(path.dirname(outputPath), { recursive: true, mode: 0o700 })
fs.writeFileSync(
  outputPath,
  [
    '# Generated package runtime configuration. Public values only.',
    `AUTH_SERVICE_URL=${JSON.stringify(authServiceUrl)}`,
    `NOOP_DESKTOP_LOGIN_ENABLED=${JSON.stringify(rawLoginEnabled)}`,
    ...(productBffUrl ? [`BFF_URL=${JSON.stringify(productBffUrl)}`] : []),
    '',
  ].join('\n'),
  { encoding: 'utf8', mode: 0o600 }
)
process.stdout.write('Prepared Desktop production environment.\n')
