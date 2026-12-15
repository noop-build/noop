import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { OpenCodeDriverError } from './errors.js'

const COPILOT_PROVIDER = 'github-copilot'

type OpenCodeOAuthCredential = {
  type: 'oauth'
  refresh: string
  access?: string
  expires?: number
}

export async function resolveOpenCodeCopilotToken(input?: {
  environment?: NodeJS.ProcessEnv
  authPath?: string
}) {
  const environment = input?.environment ?? process.env
  const configured = environment.COPILOT_GITHUB_TOKEN?.trim()
  if (configured) return configured

  const authPath =
    input?.authPath ??
    path.join(
      environment.XDG_DATA_HOME?.trim() || path.join(os.homedir(), '.local', 'share'),
      'opencode',
      'auth.json'
    )
  let raw: string
  try {
    raw = await readFile(authPath, 'utf8')
  } catch (error) {
    throw new OpenCodeDriverError(
      'credential_unavailable',
      `GitHub Copilot credential is unavailable. Sign in with OpenCode or set COPILOT_GITHUB_TOKEN.`,
      { cause: error }
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new OpenCodeDriverError(
      'credential_unavailable',
      'OpenCode GitHub Copilot credential storage is invalid.',
      { cause: error }
    )
  }
  const credential = readCopilotCredential(parsed)
  if (!credential) {
    throw new OpenCodeDriverError(
      'credential_unavailable',
      'GitHub Copilot is not authenticated in OpenCode.'
    )
  }
  return credential.refresh.trim()
}

function readCopilotCredential(value: unknown): OpenCodeOAuthCredential | null {
  if (!isRecord(value)) return null
  const credential = value[COPILOT_PROVIDER]
  if (
    !isRecord(credential) ||
    credential.type !== 'oauth' ||
    typeof credential.refresh !== 'string' ||
    !credential.refresh.trim()
  ) {
    return null
  }
  return {
    type: 'oauth',
    refresh: credential.refresh,
    ...(typeof credential.access === 'string'
      ? { access: credential.access }
      : {}),
    ...(typeof credential.expires === 'number'
      ? { expires: credential.expires }
      : {}),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
