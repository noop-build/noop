// A fake Electron main for the desktop bridge (`packages/desktop/src/core/native-ui-bridge.ts`):
// the same JSONL JSON-RPC on a unix socket, answering `desktop/invoke` from canned, made-up
// statuses and sending `desktop/event` notifications the way main publishes them. For headless
// snapshots only (`noop_native_snapshot --desktop-socket`); no real accounts, keys or emails.
//
//   node desktop-bridge-fixture.mjs SOCKET_PATH REQUEST_LOG_PATH
//
// Optional environment:
//   FIXTURE_APPEARANCE=PATH  `desktop-appearance.json` to read and write (a temp file; never a
//                            real profile). Without it the appearance lives in memory, onboarded.
//   FIXTURE_LOGIN=signedOut|signedIn  turns `loginEnabled` on with that starting auth state.
//   FIXTURE_CODEX_EXTRA=1    adds two more connected Codex accounts (one at its limit).
//   FIXTURE_LINK=connected   starts Link's wallet connected (`connecting` shows a made-up phrase).
//   FIXTURE_VAULT_EMPTY=1    starts with an empty Vault.
//
// Every request is appended to REQUEST_LOG_PATH as one JSON line, with key, token and code
// arguments replaced by "[redacted]". The process exits when its stdin closes.

import fs from 'node:fs'
import net from 'node:net'
import zlib from 'node:zlib'

const [socketPath, logPath] = process.argv.slice(2)
if (!socketPath || !logPath) {
  console.error('usage: node desktop-bridge-fixture.mjs SOCKET_PATH REQUEST_LOG_PATH')
  process.exit(2)
}

const now = Date.now()
const state = {
  localAgents: {
    scanning: false,
    runtimeSupported: true,
    agents: [
      { id: 'codex', name: 'Codex', vendor: 'OpenAI', summary: 'Codex app-server', availability: 'detected', detected: true, readiness: { state: 'ready', auth: 'signed-in' } },
      { id: 'claude', name: 'Claude Code', vendor: 'Anthropic', summary: 'Claude Agent SDK', availability: 'detected', detected: true, readiness: { state: 'ready', auth: 'api-key' } },
      { id: 'copilot', name: 'GitHub Copilot CLI', vendor: 'GitHub', summary: 'ACP agent', availability: 'detected', detected: true, readiness: { state: 'unknown' } },
      { id: 'opencode', name: 'OpenCode', vendor: 'SST', summary: 'ACP agent', availability: 'detected', detected: true, readiness: { state: 'ready', auth: 'signed-in' },
        models: [{ id: '', displayName: 'Default', isDefault: true }, { id: 'example/fixture-small', displayName: 'Fixture Small', isDefault: false }, { id: 'example/fixture-large', displayName: 'Fixture Large', isDefault: false }] },
      { id: 'pi', name: 'Pi', vendor: 'Example', summary: 'Pi RPC agent', availability: 'detected', detected: true, modelsError: 'pi exited with code 1',
        readiness: { state: 'not-ready', auth: 'signed-out', reason: 'No API key found.', fixes: [{ kind: 'login' }, { kind: 'api-key', envName: 'EXAMPLE_API_KEY' }] } },
      { id: 'gemini', name: 'Gemini CLI', vendor: 'Google', summary: 'ACP agent', availability: 'missing', detected: false },
      { id: 'goose', name: 'Goose', vendor: 'Block', summary: 'ACP agent', availability: 'missing', detected: false, management: 'coming-soon' },
    ].map((agent) => ({ management: 'supported', protocol: 'acp', executablePath: null, source: null, managed: !['pi', 'gemini', 'goose'].includes(agent.id), ...agent })),
  },
  overrides: { codex: { model: 'gpt-6-luna', effort: 'medium' }, claude: { model: 'retired-fixture-model' } },
  catalog: {
    revision: 1,
    entries: [{ harness: 'codex', accountRef: null, status: 'ready',
      models: [{ harness: 'codex', provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: true, capabilities: { reasoningEfforts: ['low', 'medium', 'high'] } }] }],
  },
  inventory: { coordinator: { driverId: 'codex', source: 'user', version: 'codex-cli 0.0.0-fixture' } },
  driver: { driverId: 'codex', locked: false, source: 'preference' },
  codex: {
    apiKey: null,
    requiresCredential: false,
    defaultAccountRef: 'codex:local',
    accounts: [
      {
        accountRef: 'codex:local', kind: 'chatgpt', email: 'dev@example.test', planType: 'pro', status: 'connected',
        isLocal: true, accessTokenExpiresAt: null, isDefault: true,
        models: [
          { id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: true },
          { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', isDefault: false },
        ],
        quota: {
          fetchedAt: new Date(now).toISOString(), error: null,
          buckets: [{
            limitId: 'codex', limitName: 'Codex',
            primary: { usedPercent: 62, windowDurationMins: 300, resetsAt: Math.floor(now / 1000) + 3600 },
            secondary: { usedPercent: 18, windowDurationMins: 10080, resetsAt: Math.floor(now / 1000) + 86400 * 3 },
            reached: null, credits: { hasCredits: true, unlimited: false, balance: '12' },
          }],
        },
      },
      {
        accountRef: 'codex:acct-2', kind: 'chatgpt', email: 'second@example.test', planType: null, status: 'reauth_required',
        isLocal: false, accessTokenExpiresAt: null, isDefault: false, models: [], quota: null,
      },
    ],
    login: { state: 'idle' },
  },
  claude: {
    defaultAccountRef: 'claude:local',
    accounts: [
      { accountRef: 'claude:local', kind: 'localCli', label: null, email: 'dev@example.test', planType: 'max', status: 'connected', isDefault: true, isLocal: true, authHint: null,
        models: [
          { value: 'default', resolvedModel: null, displayName: 'Default (recommended)', description: '' },
          { value: 'fixture-sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Fixture Sonnet', description: '' },
          { value: 'fixture-haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Fixture Haiku', description: '' },
        ],
        modelsError: null },
      { accountRef: 'claude:key-1', kind: 'apiKey', label: 'Work', email: null, planType: null, status: 'connected', isDefault: false, isLocal: false, authHint: null, models: [], modelsError: 'claude exited with code 1' },
    ],
    login: { state: 'idle' },
  },
  claudeUsage: {
    subscriptionType: 'max', planTier: 'max_20x', fetchedAt: new Date(now).toISOString(), refreshFailed: false,
    fiveHour: { usedPercent: 41, resetsAt: new Date(now + 2 * 3600e3).toISOString() },
    weekly: { usedPercent: 83, resetsAt: new Date(now + 4 * 86400e3).toISOString() },
    recent: { since: new Date(now - 86400e3).toISOString(), totalTokens: 1234567, bots: [{ botId: 'reviewer', totalTokens: 1000000, cachedInputTokens: 0, outputTokens: 0 }, { botId: null, totalTokens: 234567, cachedInputTokens: 0, outputTokens: 0 }] },
  },
  copilot: {
    defaultAccountRef: 'copilot:local',
    accounts: [
      { accountRef: 'copilot:local', kind: 'localCli', label: 'Copilot CLI login', detail: 'Signed in as dev-example', status: 'connected', statusDetail: null, isDefault: true, isLocal: true },
      { accountRef: 'copilot:token-1', kind: 'token', label: 'Work token', detail: 'github_pat_…0000', status: 'connected', statusDetail: 'Token works', isDefault: false, isLocal: false,
        quota: { premiumRemaining: 120, premiumEntitlement: 300, premiumUnlimited: false, resetDate: '2027-01-01', plan: 'business' } },
      { accountRef: 'copilot:byok-1', kind: 'byok', label: 'Local Ollama', detail: 'openai · llama3 · http://127.0.0.1:11434/v1', status: 'unchecked', statusDetail: null, isDefault: false, isLocal: false },
    ],
  },
  opencode: { state: 'idle' },
  // Connectors (`desktop:mcp-servers:*`): made-up servers, statuses and agent configs.
  mcp: {
    servers: [
      { id: 'srv-linear', name: 'linear', transport: { type: 'http', url: 'https://mcp.example.test/linear', headerKeys: [] }, auth: 'oauth', agentsOff: [],
        workspaces: { later: true, on: [], off: [] }, sharedProcess: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
        secrets: { headers: [], env: [] }, signedIn: true },
      { id: 'srv-docs', name: 'fixture-docs', transport: { type: 'http', url: 'https://mcp.example.test/docs', headerKeys: [] }, auth: 'none', agentsOff: [],
        workspaces: { later: true, on: [], off: [] }, sharedProcess: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
        secrets: { headers: [], env: [] }, signedIn: false },
      { id: 'srv-pw', name: 'playwright', transport: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest', '--fixture dir'], env: { DEBUG: 'pw:api' }, secretEnvKeys: ['EXAMPLE_TOKEN'] },
        auth: 'none', agentsOff: ['claude'], workspaces: { later: false, on: ['p1'], off: [] }, sharedProcess: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
        secrets: { headers: [], env: [{ key: 'EXAMPLE_TOKEN', configured: true }] }, signedIn: false },
      { id: 'srv-broken', name: 'broken-tool', transport: { type: 'stdio', command: 'fixture-missing-cmd', args: [], env: {}, secretEnvKeys: [] }, auth: 'none', agentsOff: [],
        workspaces: { later: true, on: [], off: [] }, sharedProcess: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
        secrets: { headers: [], env: [] }, signedIn: false },
    ],
    credentialsUnavailable: false,
    problems: [
      { serverId: 'srv-linear', status: 'ok' },
      { serverId: 'srv-docs', status: 'needs_sign_in' },
      { serverId: 'srv-pw', status: 'ok' },
      { serverId: 'srv-broken', status: 'command_not_found' },
    ],
    discovered: [
      { key: 'codex:filesystem', name: 'filesystem', transportType: 'stdio', transportSummary: 'npx -y @example/fs-server /Users/example/code', envKeys: [], headerKeys: [],
        harnesses: ['codex', 'claude-desktop'], sources: [{ harness: 'codex', configPath: '/Users/example/.codex/config.toml' }, { harness: 'claude-desktop', configPath: '/Users/example/Library/Application Support/Claude/claude_desktop_config.json' }],
        movable: true, blockers: [], inNoop: false },
      { key: 'claude:legacy-sse', name: 'legacy-sse', transportType: 'sse', transportSummary: 'https://sse.example.test/events', envKeys: [], headerKeys: [],
        harnesses: ['claude'], sources: [{ harness: 'claude', configPath: '/Users/example/.claude.json' }], movable: false, blockers: ['sse', 'tool_filters'], inNoop: false },
      { key: 'codex:linear', name: 'linear', transportType: 'http', transportSummary: 'https://mcp.example.test/linear', envKeys: [], headerKeys: [],
        harnesses: ['codex'], sources: [{ harness: 'codex', configPath: '/Users/example/.codex/config.toml' }], movable: true, blockers: [], inNoop: true },
    ],
  },
  workspace: {
    projects: [
      { projectId: 'p1', root: '/Users/example/code/demo-app', displayName: 'demo-app' },
      { projectId: 'p2', root: '/Users/example/.noop/bots/reviewer/workspace', displayName: 'workspace' },
      { projectId: 'p3', root: '/Users/example/other/deep/path/demo-app', displayName: 'demo-app' },
    ],
    projectId: 'p1',
  },
  unifier: {
    syncing: false, lastSyncedAt: null, lastReason: null, error: null,
    skills: {
      skillsDir: '/Users/example/.noop/skills', totalLoaded: 3, symlinkedCount: 2, createdLinks: 0, updatedLinks: 0, cleanedStaleLinks: 2,
      items: [
        { slug: 'fixture-pdf', name: 'Fixture PDF tools', description: 'Reads and fills made-up PDF forms for the fixture.', noopSkillPath: '', targetPath: '', isSymlink: true, owners: ['claude', 'codex'] },
        { slug: 'fixture-lint', name: 'Fixture lint', description: '', noopSkillPath: '', targetPath: '', isSymlink: false, owners: ['codex'] },
        { slug: 'fixture-release', name: 'Fixture release notes', description: 'Drafts release notes from example commits.', noopSkillPath: '', targetPath: '', isSymlink: true, owners: ['pi'] },
      ],
    },
    mcp: {},
  },
  capabilities: { appVersion: '0.0.0-fixture', loginEnabled: Boolean(process.env.FIXTURE_LOGIN) },
  auth: process.env.FIXTURE_LOGIN === 'signedIn'
    ? { state: 'signedIn', user: { id: 'u-fixture', email: 'dev@example.test', name: 'Example Dev', avatarUrl: null }, message: null }
    : process.env.FIXTURE_LOGIN
      ? { state: 'signedOut', user: null, message: null }
      : { state: 'unavailable', user: null, message: 'Desktop sign-in is disabled in this build.' },
  update: { phase: 'idle', version: null, percent: null, message: null },
  mobile: {
    listening: { host: '192.0.2.10', port: 4317 },
    pendingOffer: null,
    devices: [
      { deviceId: 'dev-1', name: 'Example Phone', lastSeenAt: now - 3600e3 },
      { deviceId: 'dev-2', name: 'Example Tablet', lastSeenAt: null },
    ],
  },
  link: { state: process.env.FIXTURE_LINK ?? 'disconnected' },
  // Vault: the renderer's view only (no passwords, keys, card numbers or env values).
  vault: [
    { id: 'v-login', kind: 'login', label: 'Example work login', hint: 'Use for the example dashboard', origin: 'https://login.example.test', username: 'dev@example.test',
      hasTotp: true, allowedAgents: [{ id: 'agent-codex', label: 'Codex · Example bot' }], totpAllowedAgents: [{ id: 'agent-codex', label: 'Codex · Example bot' }] },
    { id: 'v-passkey', kind: 'passkey', label: 'Example passkey', hint: '', origin: 'https://passkey.example.test', signInUrl: 'https://passkey.example.test/login' },
    { id: 'v-card', kind: 'payment', label: 'Example travel card', hint: '', last4: '0000', expiry: '12/30' },
    { id: 'v-contact', kind: 'contact', label: 'Example home', hint: '', name: 'Example Person', email: 'person@example.test', phone: '+1 555 0100', address: '1 Example Road',
      allowedAgents: [{ id: 'agent-claude', label: 'Claude Code', fields: ['name', 'email'] }] },
    { id: 'v-env', kind: 'env', label: 'EXAMPLE_API_KEY', hint: 'Example API', origin: 'https://api.example.test', auth: 'bearer', allowedAgents: [{ id: 'agent-codex', label: 'Codex · Example bot' }] },
  ],
}

/** A made-up QR-like PNG (a checker pattern), as a data URL. */
function fakeQrDataUrl() {
  const size = 29, scale = 4, px = size * scale
  const raw = Buffer.alloc((px * 3 + 1) * px)
  for (let y = 0; y < px; y++) {
    raw[y * (px * 3 + 1)] = 0
    for (let x = 0; x < px; x++) {
      const cx = Math.floor(x / scale), cy = Math.floor(y / scale)
      const finder = (cx < 7 && cy < 7) || (cx >= size - 7 && cy < 7) || (cx < 7 && cy >= size - 7)
      const dark = finder ? (Math.max(Math.abs((cx % (size - 7)) - 3), Math.abs((cy % (size - 7)) - 3)) !== 2) : ((cx * 7 + cy * 13 + cx * cy) % 3 === 0)
      raw.fill(dark ? 0 : 255, y * (px * 3 + 1) + 1 + x * 3, y * (px * 3 + 1) + 4 + x * 3)
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(px, 0); ihdr.writeUInt32BE(px, 4); ihdr[8] = 8; ihdr[9] = 2
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  return `data:image/png;base64,${png.toString('base64')}`
}

// `desktop-appearance.json` as `DesktopAppearanceController` keeps it (version 1).
const appearancePath = process.env.FIXTURE_APPEARANCE
const readAppearance = () => {
  const raw = appearancePath && fs.existsSync(appearancePath) ? JSON.parse(fs.readFileSync(appearancePath, 'utf8')) : { onboardingCompleted: true, tourCompleted: true }
  return { theme: raw.theme ?? 'light', onboardingCompleted: raw.onboardingCompleted === true, tourCompleted: raw.tourCompleted === true,
    managedAgentIds: raw.managedAgentIds ?? [], memoryEnabled: raw.memoryEnabled === true }
}
state.appearance = readAppearance()
const writeAppearance = () => {
  if (appearancePath) fs.writeFileSync(appearancePath, JSON.stringify({ version: 1, ...state.appearance }, null, 2) + '\n')
  publish('appearance')
  return state.appearance
}
const THEMES = ['light', 'warm', 'dark', 'dim']
if (process.env.FIXTURE_VAULT_EMPTY) state.vault = []
if (process.env.FIXTURE_CODEX_EXTRA) {
  state.codex.accounts.push(
    { accountRef: 'codex:acct-3', kind: 'chatgpt', email: 'team@example.test', planType: 'team', status: 'connected', isLocal: false, accessTokenExpiresAt: null, isDefault: false, models: [],
      quota: { fetchedAt: new Date(now).toISOString(), error: null, buckets: [{ limitId: 'codex', limitName: 'Codex', primary: { usedPercent: 24, windowDurationMins: 300, resetsAt: Math.floor(now / 1000) + 7200 }, secondary: null, reached: null, credits: null }] } },
    { accountRef: 'codex:acct-4', kind: 'chatgpt', email: 'spare@example.test', planType: 'plus', status: 'connected', isLocal: false, accessTokenExpiresAt: null, isDefault: false, models: [],
      quota: { fetchedAt: new Date(now).toISOString(), error: null, buckets: [{ limitId: 'codex', limitName: 'Codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor(now / 1000) + 5400 }, secondary: null, reached: null, credits: null }] } },
  )
}

const events = {
  localAgents: 'desktop:local-agents-changed',
  codex: 'desktop:codex-auth-status-changed',
  claude: 'desktop:claude-auth-status-changed',
  copilot: 'desktop:copilot-auth-status-changed',
  opencode: 'desktop:opencode-access-status-changed',
  overrides: 'desktop:harness-overrides-changed',
  inventory: 'desktop:agent-inventory-changed',
  driver: 'desktop:driver-preference-changed',
  workspace: 'desktop:workspace-status-changed',
  unifier: 'desktop:harness-unifier-changed',
  update: 'desktop:update-status-changed',
  mobile: 'desktop:mobile-companion-changed',
  appearance: 'desktop:appearance-changed',
  auth: 'desktop:auth-status-changed',
}

const sendEvent = (channel, payload) => {
  const line = JSON.stringify({ jsonrpc: '2.0', method: 'desktop/event', params: { channel, payload } }) + '\n'
  for (const socket of sockets) socket.write(line)
}
const mcpChanged = (event = {}) => sendEvent('desktop:mcp-servers-changed', event)
const ok = (value) => ({ ok: true, value })
const fail = (code, message = code) => ({ ok: false, code, message })
const mcpServer = (id) => state.mcp.servers.find((s) => s.id === id)
const touch = (s) => { s.updatedAt = new Date().toISOString() }
let seq = 0
const toView = (input) => {
  const t = input.transport
  const transport = t.type === 'http'
    ? { type: 'http', url: t.url, headerKeys: Object.keys(t.headers ?? {}) }
    : { type: 'stdio', command: t.command, args: t.args ?? [], env: Object.fromEntries(Object.entries(t.env ?? {}).filter(([k]) => !(t.secretEnvKeys ?? []).includes(k))), secretEnvKeys: t.secretEnvKeys ?? [] }
  return {
    transport,
    secrets: {
      headers: Object.keys(t.headers ?? {}).map((key) => ({ key, configured: true })),
      env: (t.secretEnvKeys ?? []).map((key) => ({ key, configured: true })),
    },
  }
}
const mcpHandlers = {
  list: () => ok({ servers: state.mcp.servers, credentialsUnavailable: state.mcp.credentialsUnavailable }),
  problems: () => ok(state.mcp.problems),
  discover: () => ok(state.mcp.discovered),
  'parse-paste': (text) => {
    if (/sse/i.test(text)) return ok({ ok: false, code: 'mcp_paste_transport_unsupported' })
    if (/mcpServers/.test(text)) {
      return ok({ ok: true, candidates: [
        { name: 'fixture-one', transport: { type: 'stdio', command: 'node', args: ['one.js'], env: {} } },
        { name: 'fixture-two', transport: { type: 'http', url: 'https://mcp.example.test/two', headers: {} } },
      ] })
    }
    return ok({ ok: true, candidates: [{ name: 'fixture-pasted', transport: { type: 'http', url: text.trim(), headers: {} } }] })
  },
  add: (input) => {
    if (input.name === 'linear' || input.name === 'taken') return fail('mcp_server_name_taken')
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.name)) return fail('mcp_server_name_invalid')
    const id = `srv-new-${++seq}`
    const view = { id, name: input.name, auth: input.transport.type === 'http' && Object.keys(input.transport.headers ?? {}).length ? 'headers' : 'none',
      agentsOff: [], workspaces: { later: true, on: [], off: [] }, sharedProcess: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), signedIn: false, ...toView(input) }
    state.mcp.servers.push(view)
    state.mcp.problems.push({ serverId: id, status: view.auth === 'none' && input.transport.type === 'http' ? 'needs_sign_in' : 'ok' })
    mcpChanged()
    return ok({ server: view, needsSignIn: view.auth === 'none' && input.transport.type === 'http' })
  },
  update: (id, patch) => {
    const s = mcpServer(id)
    if (!s) return fail('mcp_server_gone')
    if (patch.name !== undefined) {
      if (patch.name === 'taken') return fail('mcp_server_name_taken')
      s.name = patch.name
    }
    if (patch.transport) Object.assign(s, toView(patch))
    touch(s)
    mcpChanged()
    return ok({ server: s, needsSignIn: false })
  },
  remove: (id) => {
    state.mcp.servers = state.mcp.servers.filter((s) => s.id !== id)
    mcpChanged()
    return ok(null)
  },
  'set-agent-enabled': (id, harness, enabled) => {
    const s = mcpServer(id)
    s.agentsOff = enabled ? s.agentsOff.filter((h) => h !== harness) : [...s.agentsOff, harness]
    touch(s); mcpChanged()
    return ok(s)
  },
  'set-workspaces': (id, workspaces) => {
    const s = mcpServer(id)
    s.workspaces = workspaces
    touch(s); mcpChanged()
    return ok(s)
  },
  'set-shared-process': (id, on) => {
    const s = mcpServer(id)
    if (s.transport.type === 'http') return fail('mcp_shared_process_http')
    s.sharedProcess = on
    touch(s); mcpChanged()
    return ok(s)
  },
  'sign-in-start': (id) => {
    const attemptId = `attempt-${++seq}`
    // The browser step "finishes" a moment later: fixture-docs fails to reach its server, the rest sign in.
    setTimeout(() => {
      const s = mcpServer(id)
      const result = s?.name === 'fixture-docs' ? { ok: false, code: 'mcp_sign_in_failed', message: 'fetch failed' } : { ok: true }
      if (result.ok && s) {
        s.signedIn = true; s.auth = 'oauth'
        state.mcp.problems = state.mcp.problems.map((p) => (p.serverId === id ? { ...p, status: 'ok' } : p))
      }
      mcpChanged({ signIn: { serverId: id, attemptId, result } })
    }, 400)
    return ok({ attemptId })
  },
  'sign-in-cancel': () => ok(null),
  'sign-out': (id) => {
    const s = mcpServer(id)
    s.signedIn = false
    state.mcp.problems = state.mcp.problems.map((p) => (p.serverId === id ? { ...p, status: 'needs_sign_in' } : p))
    mcpChanged()
    return ok(null)
  },
  copy: (key) => {
    const row = state.mcp.discovered.find((r) => r.key === key)
    return mcpHandlers.add({ name: `${row.name}-copy`, transport: { type: 'stdio', command: 'npx', args: ['-y', '@example/fs-server'], env: {} } })
  },
  move: (key) => {
    const row = state.mcp.discovered.find((r) => r.key === key)
    if (!row) return fail('mcp_discovery_stale')
    row.inNoop = true
    return mcpHandlers.add({ name: row.name, transport: { type: 'stdio', command: 'npx', args: ['-y', '@example/fs-server'], env: {} } })
  },
  'move-all': () => {
    const rows = state.mcp.discovered.filter((r) => r.movable && !r.inNoop)
    return ok(rows.map((row) => (row.name === 'filesystem' ? (mcpHandlers.move(row.key), { key: row.key, name: row.name, ok: true }) : { key: row.key, name: row.name, ok: false, code: 'mcp_move_file_changed' })))
  },
}

const VAULT_REQUIRED = { login: ['label', 'origin', 'username'], passkey: ['label', 'signInUrl'], payment: ['label', 'expiry'], contact: ['label'], env: ['label'] }
const vaultHandlers = {
  'desktop:vault-list': () => state.vault,
  'desktop:vault-save': (draft) => {
    for (const field of VAULT_REQUIRED[draft.kind]) if (!draft[field]) throw new Error(`${field} is required.`)
    if (draft.kind === 'env' && draft.origin && !draft.origin.startsWith('https://')) throw new Error('Use an HTTPS origin.')
    const keep = state.vault.find((item) => item.id === draft.id) ?? {}
    // Only the renderer's view is kept: no secret, card number or TOTP key.
    const { secret, totp, removeTotp, ...view } = draft
    const item = { ...keep, ...view, id: draft.id ?? `v-new-${++seq}` }
    if (draft.kind === 'payment' && secret) item.last4 = String(secret).slice(-4)
    if (draft.kind === 'login') item.hasTotp = removeTotp ? false : Boolean(totp) || Boolean(keep.hasTotp)
    state.vault = draft.id ? state.vault.map((row) => (row.id === draft.id ? item : row)) : [...state.vault, item]
    return state.vault
  },
  'desktop:vault-remove': (id) => (state.vault = state.vault.filter((item) => item.id !== id)),
  'desktop:vault-revoke': (id, agentId, scope) => {
    state.vault = state.vault.map((item) => {
      if (item.id !== id) return item
      return scope === 'totp'
        ? { ...item, totpAllowedAgents: (item.totpAllowedAgents ?? []).filter((a) => a.id !== agentId) }
        : { ...item, allowedAgents: (item.allowedAgents ?? []).filter((a) => a.id !== agentId) }
    })
    return state.vault
  },
  // Main copies the value to the clipboard; the fixture copies nothing.
  'desktop:vault-copy-env': () => true,
  'desktop:link-wallet-status': () => state.link,
  'desktop:link-wallet-connect': () => (state.link = { state: 'connecting', phrase: 'example quiet harbor' }),
  'desktop:link-wallet-cancel': () => { state.link = { state: 'disconnected' } },
  'desktop:link-wallet-disconnect': () => (state.link = { state: 'disconnected' }),
}

const agent = (id) => state.localAgents.agents.find((a) => a.id === id)

const sockets = new Set()
const publish = (key) => {
  const line = JSON.stringify({ jsonrpc: '2.0', method: 'desktop/event', params: { channel: events[key], payload: state[key] } }) + '\n'
  for (const socket of sockets) socket.write(line)
}

const deviceLogin = { verificationUrl: 'https://auth.example.test/codex/device', userCode: 'ABCD-1234' }

// Channel → [state key it changes, change]. A change may throw to answer an error.
const handlers = {
  'desktop:discover-local-agents': (input) => {
    // A scan finds one more agent.
    if (input?.refresh) agent('gemini').availability = 'detected'
    if (input?.refresh) agent('gemini').detected = true
    publish('localAgents')
    return state.localAgents
  },
  'desktop:set-managed-agents': (ids) => {
    for (const a of state.localAgents.agents) a.managed = ids.includes(a.id)
    publish('localAgents')
    return state.localAgents
  },
  'desktop:check-agent-readiness': (ids) => {
    for (const id of ids) agent(id).readiness = { ...agent(id).readiness, state: 'checking' }
    publish('localAgents')
    return state.localAgents
  },
  'desktop:sign-in-agent': (id) => {
    agent(id).signingIn = true
    delete agent(id).signInFailure
    publish('localAgents')
    // Copilot's sign-in fails a moment later, with main's reason on its row.
    if (id === 'copilot') {
      setTimeout(() => {
        agent(id).signingIn = false
        agent(id).signInFailure = { reason: 'The sign-in window closed before GitHub finished.' }
        publish('localAgents')
      }, 300)
    }
    return state.localAgents
  },
  'desktop:cancel-agent-sign-in': (id) => {
    agent(id).signingIn = false
    publish('localAgents')
  },
  'desktop:set-agent-api-key': () => {
    throw new Error('The fixture keeps no API keys.')
  },
  'desktop:get-harness-overrides': () => state.overrides,
  'desktop:set-harness-default-model': ({ harness, model }) => {
    state.overrides[harness] = { ...state.overrides[harness], model: model ?? undefined }
    if (model === null) delete state.overrides[harness].model
    publish('overrides')
    return state.overrides
  },
  'desktop:set-harness-default-effort': ({ harness, effort }) => {
    if (effort === 'high') throw new Error('Default effort choice is invalid.')
    state.overrides[harness] = { ...state.overrides[harness], effort: effort ?? undefined }
    publish('overrides')
    return state.overrides
  },
  'desktop:models-list': () => state.catalog,
  'desktop:get-agent-inventory': () => state.inventory,
  'desktop:get-driver-preference': () => state.driver,
  'desktop:select-driver-preference': (driverId) => {
    state.driver = { ...state.driver, driverId }
    state.inventory = { coordinator: { ...state.inventory.coordinator, driverId } }
    publish('inventory')
    return state.driver
  },
  'desktop:restart-agent-protocol': () => ({ state: 'available' }),
  'desktop:get-codex-auth-status': () => state.codex,
  'desktop:get-claude-auth-status': () => state.claude,
  'desktop:get-copilot-auth-status': () => state.copilot,
  'desktop:get-opencode-access-status': () => state.opencode,
  'desktop:get-claude-usage': () => state.claudeUsage,
  'desktop:start-codex-device-login': () => {
    state.codex.login = { state: 'waiting', accountRef: 'codex:new', mode: 'add', ...deviceLogin }
    publish('codex')
    return state.codex
  },
  'desktop:cancel-codex-device-login': () => {
    state.codex.login = { state: 'idle' }
    publish('codex')
    return state.codex
  },
  'desktop:popup-codex-device-login-browsers': () => undefined,
  'desktop:reauth-codex-account': () => {
    throw new Error('Codex could not reach the account service.')
  },
  'desktop:set-default-codex-account': (ref) => {
    for (const account of state.codex.accounts) account.isDefault = account.accountRef === ref
    state.codex.defaultAccountRef = ref
    publish('codex')
    return state.codex
  },
  'desktop:start-claude-oauth-login': () => {
    state.claude.login = { state: 'waiting', verificationUrl: 'https://auth.example.test/claude' }
    publish('claude')
    return state.claude
  },
  'desktop:cancel-claude-oauth-login': () => {
    state.claude.login = { state: 'idle' }
    publish('claude')
    return state.claude
  },
  'desktop:add-copilot-token-account': (input) => {
    state.copilot.accounts.push({ accountRef: 'copilot:token-2', kind: 'token', label: input.label ?? 'GitHub token', detail: 'github_pat_…9999', status: 'unchecked', statusDetail: null, isDefault: false, isLocal: false })
    publish('copilot')
    return state.copilot
  },
  ...Object.fromEntries(Object.entries(mcpHandlers).map(([name, fn]) => [`desktop:mcp-servers:${name}`, fn])),
  ...vaultHandlers,
  'desktop:get-workspace-status': () => state.workspace,
  // Made-up dirty counts per project.
  'desktop:workspace-git-status': (projectId) => ({ projectId, dirtyCount: projectId === 'p1' ? 3 : 0 }),
  'desktop:select-workspace': (projectId) => {
    if (typeof projectId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(projectId)) throw new Error('Desktop project selection is invalid.')
    state.workspace = { ...state.workspace, projectId }
    publish('workspace')
    return state.workspace
  },
  'desktop:bots-ensure-project': (botId) => {
    if (typeof botId !== 'string') throw new Error('Invalid bot id.')
    return { projectId: `bot-${botId}` }
  },
  'desktop:get-appearance': () => state.appearance,
  'desktop:set-appearance-theme': (theme) => {
    if (!THEMES.includes(theme)) throw new Error('Desktop theme is invalid.')
    state.appearance = { ...state.appearance, theme }
    return writeAppearance()
  },
  'desktop:complete-onboarding': (input) => {
    if (!input || typeof input !== 'object') throw new Error('Onboarding payload is invalid.')
    if (!THEMES.includes(input.theme)) throw new Error('Desktop theme is invalid.')
    if (!Array.isArray(input.managedAgentIds) || input.managedAgentIds.some((id) => !agent(id))) throw new Error('Managed agent selection is invalid.')
    if (typeof input.memoryEnabled !== 'boolean') throw new Error('Memory choice is invalid.')
    state.appearance = { ...state.appearance, theme: input.theme, onboardingCompleted: true, managedAgentIds: input.managedAgentIds, memoryEnabled: input.memoryEnabled }
    for (const a of state.localAgents.agents) a.managed = input.managedAgentIds.includes(a.id)
    publish('localAgents')
    return writeAppearance()
  },
  'desktop:complete-tour': () => {
    state.appearance = { ...state.appearance, tourCompleted: true }
    return writeAppearance()
  },
  'desktop:get-auth-status': () => state.auth,
  // Main opens the sign-in page in the browser; the fixture signs a made-up user in a moment later.
  'desktop:open-login': () => {
    if (!state.capabilities.loginEnabled) throw new Error('Desktop auth is not ready.')
    state.auth = { state: 'signingIn', user: null, message: null }
    publish('auth')
    setTimeout(() => {
      state.auth = { state: 'signedIn', user: { id: 'u-fixture', email: 'dev@example.test', name: 'Example Dev', avatarUrl: null }, message: null }
      publish('auth')
    }, 300)
  },
  'desktop:sign-out': () => {
    state.auth = { state: 'signedOut', user: null, message: null }
    publish('auth')
  },
  // Main reveals the file in Finder; the fixture does nothing.
  'desktop:reveal-chat-file': () => undefined,
  'desktop:get-harness-unifier-status': () => state.unifier,
  'desktop:sync-harness-unifier': () => {
    state.unifier = { ...state.unifier, syncing: true }
    publish('unifier')
    state.unifier = { ...state.unifier, syncing: false, skills: { ...state.unifier.skills, cleanedStaleLinks: 0, totalLoaded: 4,
      items: [...state.unifier.skills.items, { slug: 'fixture-new', name: 'Fixture new skill', description: 'Found by Sync.', noopSkillPath: '', targetPath: '', isSymlink: true, owners: ['claude'] }] } }
    setTimeout(() => publish('unifier'), 50)
    return state.unifier
  },
  'desktop:get-capabilities': () => state.capabilities,
  'desktop:get-update-status': () => state.update,
  // Never reaches an updater: "checking", then a made-up version a moment later.
  'desktop:check-for-update': () => {
    state.update = { phase: 'checking', version: null, percent: null, message: null }
    publish('update')
    setTimeout(() => {
      state.update = { phase: 'available', version: '9.9.9-fixture', percent: null, message: null }
      publish('update')
    }, 300)
    return state.update
  },
  'desktop:mobile-companion-get-status': () => state.mobile,
  'desktop:mobile-companion-create-offer': () => {
    state.mobile = { ...state.mobile, pendingOffer: { qrDataUrl: fakeQrDataUrl(), endpoint: 'http://192.0.2.10:4317', deepLink: 'noop://pair?code=FIXTURE-0000', expiresAt: Date.now() + 5 * 60e3 } }
    publish('mobile')
    return state.mobile
  },
  'desktop:mobile-companion-remove-device': (deviceId) => {
    if (deviceId === 'dev-2') throw new Error('Example Tablet is busy. Try again.')
    state.mobile = { ...state.mobile, devices: state.mobile.devices.filter((d) => d.deviceId !== deviceId) }
    publish('mobile')
    return state.mobile
  },
  'desktop:start-opencode-login': () => {
    state.opencode = { state: 'waiting', verificationUrl: 'https://github.com/login/device', userCode: 'WXYZ-9876' }
    publish('opencode')
    return state.opencode
  },
}

const redact = (value) => {
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /key|token|code/i.test(k) ? '[redacted]' : redact(v)]))
  }
  return value
}

const log = (entry) => fs.appendFileSync(logPath, JSON.stringify(entry) + '\n')

fs.rmSync(socketPath, { force: true })
const server = net.createServer((socket) => {
  sockets.add(socket)
  let buffer = ''
  socket.on('data', (chunk) => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (!line.trim()) continue
      const message = JSON.parse(line)
      const { channel, args = [] } = message.params ?? {}
      // The OAuth code is a positional string argument.
      // An agent API key is the `value` field of `desktop:set-agent-api-key`.
      // Connector header and env values, pasted text, and Vault secrets and TOTP keys.
      const redactTransport = (t) => (t ? { ...t, headers: t.headers && Object.fromEntries(Object.keys(t.headers).map((k) => [k, '[redacted]'])), env: t.env && Object.fromEntries(Object.keys(t.env).map((k) => [k, '[redacted]'])) } : t)
      const loggedArgs =
        channel === 'desktop:submit-claude-oauth-code' || channel === 'desktop:mcp-servers:parse-paste'
          ? ['[redacted]']
          : channel === 'desktop:set-agent-api-key'
            ? args.map((input) => ({ ...redact(input), value: '[redacted]' }))
            : channel === 'desktop:mcp-servers:add' || channel === 'desktop:mcp-servers:update'
              ? args.map((input) => (input && typeof input === 'object' ? { ...input, transport: redactTransport(input.transport) } : input))
              : channel === 'desktop:vault-save'
                ? args.map((draft) => ({ ...draft, secret: draft.secret ? '[redacted]' : draft.secret, totp: draft.totp ? '[redacted]' : draft.totp }))
                : redact(args)
      log({ method: message.method, channel, args: loggedArgs })
      const handler = handlers[channel]
      let reply
      try {
        if (!handler) throw new Error(`${channel} is not in this fixture.`)
        reply = { jsonrpc: '2.0', id: message.id, result: handler(...args) ?? null }
      } catch (error) {
        reply = { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message } }
      }
      socket.write(JSON.stringify(reply) + '\n')
    }
  })
  socket.on('close', () => sockets.delete(socket))
  socket.on('error', () => sockets.delete(socket))
})
server.listen(socketPath, () => {
  fs.chmodSync(socketPath, 0o600)
  console.log(`desktop bridge fixture on ${socketPath}`)
})
process.stdin.on('end', () => {
  server.close()
  fs.rmSync(socketPath, { force: true })
  process.exit(0)
})
process.stdin.resume()
