import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { LOCAL_CODEX_ACCOUNT_REF } from './codex-profile-ids'
import type { NoopHome } from './noop-home'
import type { CodexAccountKind } from '@noop-build/agent-runtime-contracts' with {
  'resolution-mode': 'import'
}

export type CodexRuntimeLaneAccount = {
  accountRef: string
  home: string
  quotaFile: string
  kind: CodexAccountKind
}

export type CodexRuntimeLane = {
  accountRef: string
  home: string
  quotaFile: string
  kind: CodexAccountKind
  env?: Record<string, string>
  configOverrides?: string[]
}

// Share the installed CLI's setup, but never its sessions, index or databases.
function localRuntimeHome(noopHome: NoopHome, source: string): string {
  const home = noopHome.runtime.localDesktop.codexHome(LOCAL_CODEX_ACCOUNT_REF)
  if (path.resolve(source) === home) return home
  mkdirSync(home, { recursive: true, mode: 0o700 })
  for (const name of [
    'auth.json', 'config.toml', 'AGENTS.md', 'AGENTS.override.md', 'hooks.json',
    'agents', 'skills', 'rules', 'plugins',
  ]) {
    const target = path.resolve(source, name)
    const link = path.join(home, name)
    const current = lstatSync(link, { throwIfNoEntry: false })
    if (current?.isSymbolicLink()) {
      if (readlinkSync(link) === target) continue
      unlinkSync(link)
    } else if (current && existsSync(target) && !current.isDirectory()) {
      throw new Error(`Cannot link Codex settings over an existing file: ${link}`)
    }
    if (!current?.isDirectory() && existsSync(target)) {
      symlinkSync(target, link, name.includes('.') ? 'file' : 'dir')
    }
  }
  return home
}

// A ChatGPT lane can load the user's config, where the Codex desktop
// app enables this plugin. Its MCP server needs a pipe only that app provides,
// so under Noop it fails to start on every thread.
const CODEX_APP_TOOLS_PLUGIN_DISABLED =
  'plugins.codex-app-tools@openai-bundled.enabled=false'

export function buildCodexRuntimeLanes(input: {
  noopHome: NoopHome
  accounts: readonly CodexRuntimeLaneAccount[]
  openaiApiKey?: string | null
}): CodexRuntimeLane[] {
  return input.accounts.map((account) => {
    if (account.kind === 'byok') {
      const lane: CodexRuntimeLane = {
        accountRef: account.accountRef,
        home: account.home,
        quotaFile: account.quotaFile,
        kind: 'byok',
      }
      if (input.openaiApiKey) {
        lane.env = { OPENAI_API_KEY: input.openaiApiKey }
      }
      return lane
    }
    const home = account.accountRef === LOCAL_CODEX_ACCOUNT_REF
      ? localRuntimeHome(input.noopHome, account.home)
      : account.home
    return {
      accountRef: account.accountRef,
      home,
      quotaFile: account.quotaFile,
      kind: 'chatgpt',
      configOverrides: [
        CODEX_APP_TOOLS_PLUGIN_DISABLED,
        // An explicit sqlite_home in the user's config wins over CODEX_SQLITE_HOME.
        `sqlite_home=${JSON.stringify(home)}`,
      ],
    }
  })
}
