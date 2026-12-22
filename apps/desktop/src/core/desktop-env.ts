import fs from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'

const LOCAL_AUTH_SERVICE_URL = 'http://localhost:4299'
const LOCAL_PRODUCT_BFF_URL = 'http://localhost:4302'
const DESKTOP_ENV_VARIANTS = ['local', 'staging', 'production'] as const

export type DesktopEnvVariant = (typeof DESKTOP_ENV_VARIANTS)[number]

type DesktopEnvOptions = {
  appPath: string
  env: NodeJS.ProcessEnv
  isPackaged: boolean
  resourcesPath: string
}

export type DesktopEnvironment = {
  authServiceUrl: string
  productBffUrl: string | null
  envFile: string
  loginEnabled: boolean
  variant: DesktopEnvVariant
}

function parseBooleanFlag(value: string | undefined, key: string): boolean {
  if (value === undefined || value.trim() === '') return false
  const normalized = value.trim().toLowerCase()
  if (normalized === 'true') return true
  if (normalized === 'false') return false
  throw new Error(`${key} must be true or false.`)
}

function isDesktopEnvVariant(value: string): value is DesktopEnvVariant {
  return DESKTOP_ENV_VARIANTS.includes(value as DesktopEnvVariant)
}

function validateOriginUrl(
  value: string,
  isPackaged: boolean,
  label: string
) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`Desktop ${label} must be a valid absolute URL.`)
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`Desktop ${label} must use HTTP or HTTPS.`)
  }
  if (isPackaged && url.protocol !== 'https:') {
    throw new Error(`Packaged Desktop ${label} must use HTTPS.`)
  }
  if (
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `Desktop ${label} must be an origin without credentials or a path.`
    )
  }
  return url.origin
}

export function resolveDesktopEnvFile(
  options: DesktopEnvOptions
): Pick<DesktopEnvironment, 'envFile' | 'variant'> {
  if (options.isPackaged) {
    return {
      envFile: path.join(options.resourcesPath, '.env.production'),
      variant: 'production',
    }
  }

  const requestedVariant =
    options.env.NOOP_DESKTOP_ENV_VARIANT?.trim() || 'local'
  if (!isDesktopEnvVariant(requestedVariant)) {
    throw new Error(
      'NOOP_DESKTOP_ENV_VARIANT must be local, staging, or production.'
    )
  }
  const explicitEnvFile = options.env.NOOP_DESKTOP_ENV_FILE?.trim()
  if (explicitEnvFile) {
    if (!path.isAbsolute(explicitEnvFile)) {
      throw new Error('NOOP_DESKTOP_ENV_FILE must be an absolute path.')
    }
    return {
      envFile: path.normalize(explicitEnvFile),
      variant: requestedVariant,
    }
  }
  return {
    envFile: path.join(options.appPath, `.env.${requestedVariant}`),
    variant: requestedVariant,
  }
}

export function loadDesktopEnvironment(
  options: DesktopEnvOptions
): DesktopEnvironment {
  const resolved = resolveDesktopEnvFile(options)
  const hasEnvFile = fs.existsSync(resolved.envFile)
  if (options.isPackaged && !hasEnvFile) {
    throw new Error('Desktop packaged environment file is missing.')
  }

  const fileEnv = hasEnvFile
    ? parseEnv(fs.readFileSync(resolved.envFile, 'utf8'))
    : {}
  if (options.isPackaged) {
    const unsupportedKeys = Object.keys(fileEnv).filter(
      (key) =>
        key !== 'AUTH_SERVICE_URL' &&
        key !== 'BFF_URL' &&
        key !== 'NOOP_DESKTOP_LOGIN_ENABLED'
    )
    if (unsupportedKeys.length > 0) {
      throw new Error(
        `Desktop packaged environment contains unsupported keys: ${unsupportedKeys.join(', ')}.`
      )
    }
  }

  const configuredAuthServiceUrl = options.isPackaged
    ? fileEnv.AUTH_SERVICE_URL
    : options.env.AUTH_SERVICE_URL ||
      options.env.NEXT_PUBLIC_AUTH_SERVICE_URL ||
      fileEnv.AUTH_SERVICE_URL ||
      LOCAL_AUTH_SERVICE_URL
  if (!configuredAuthServiceUrl) {
    throw new Error('Desktop AUTH_SERVICE_URL is required.')
  }

  const authServiceUrl = validateOriginUrl(
    configuredAuthServiceUrl,
    options.isPackaged,
    'AUTH_SERVICE_URL'
  )
  const loginEnabled = parseBooleanFlag(
    options.isPackaged
      ? fileEnv.NOOP_DESKTOP_LOGIN_ENABLED
      : options.env.NOOP_DESKTOP_LOGIN_ENABLED ||
          fileEnv.NOOP_DESKTOP_LOGIN_ENABLED,
    'NOOP_DESKTOP_LOGIN_ENABLED'
  )
  const configuredProductBffUrl = options.isPackaged
    ? fileEnv.BFF_URL
    : options.env.BFF_URL ||
      fileEnv.BFF_URL ||
      (loginEnabled ? LOCAL_PRODUCT_BFF_URL : undefined)
  const productBffUrl = loginEnabled
    ? validateOriginUrl(
        configuredProductBffUrl || '',
        options.isPackaged,
        'BFF_URL'
      )
    : configuredProductBffUrl
      ? validateOriginUrl(
          configuredProductBffUrl,
          options.isPackaged,
          'BFF_URL'
        )
      : null
  options.env.AUTH_SERVICE_URL = authServiceUrl
  options.env.NOOP_DESKTOP_LOGIN_ENABLED = String(loginEnabled)
  if (productBffUrl) options.env.BFF_URL = productBffUrl

  return {
    ...resolved,
    authServiceUrl,
    productBffUrl,
    loginEnabled,
  }
}
