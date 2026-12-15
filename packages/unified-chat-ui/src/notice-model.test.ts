import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DISMISSED_NOTICES_STORAGE_KEY,
  buildToastNotice,
  classifyNotice,
  noticeKey,
  persistDismissedNotice,
  readDismissedNotices,
  selectToastNotices,
  toastAutoDismissMs,
} from './notice-model'
import type { AgentWarning } from './types'

const CONFIG_MESSAGE =
  'Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\n' +
  '  user (/Users/example/.codex/config.toml): `features.child_agents_md` is ignored.'

function warning(overrides: Partial<AgentWarning>): AgentWarning {
  return {
    code: 'provider_warning',
    message: 'Something happened.',
    severity: 'warning',
    recoverable: true,
    ...overrides,
  }
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  }
}

test('config/deprecation warnings are toasts, not inline retry banners', () => {
  assert.equal(classifyNotice(warning({ code: 'config_warning', message: CONFIG_MESSAGE })), 'toast')
  // Codex also re-emits the same text via the generic `warning` method.
  assert.equal(classifyNotice(warning({ code: 'provider_warning', message: CONFIG_MESSAGE })), 'toast')
  assert.equal(classifyNotice(warning({ code: 'deprecation_notice' })), 'toast')
  assert.equal(classifyNotice(warning({ code: 'mcp_server_startup_failed' })), 'toast')
  assert.equal(classifyNotice(warning({ code: 'hook.completed', severity: 'error' })), 'toast')
})

test('real retries stay inline; diagnostics stay hidden', () => {
  assert.equal(classifyNotice(warning({ code: 'provider_auto_retry' })), 'retry')
  assert.equal(classifyNotice(warning({ code: 'provider_error', severity: 'error', recoverable: true })), 'retry')
  assert.equal(classifyNotice(warning({ code: 'item_delta_without_snapshot', severity: 'error' })), 'diagnostic')
  assert.equal(classifyNotice(warning({ code: 'runtime.terminal_conflict' })), 'diagnostic')
  assert.equal(classifyNotice(warning({ code: 'claude_unmapped_message' })), 'diagnostic')
  assert.equal(classifyNotice(warning({ code: 'tool_execution_failed', severity: 'error' })), 'diagnostic')
  assert.equal(classifyNotice(warning({ code: 'provider_error', severity: 'error', recoverable: false })), 'diagnostic')
  assert.equal(classifyNotice(warning({ code: 'model_verification', severity: 'info' })), 'diagnostic')
  assert.equal(classifyNotice(warning({ code: 'model_verification', severity: 'error', recoverable: false })), 'toast')
})

test('Codex MCP server failures are titled as connector issues even when the cause mentions config.toml', () => {
  const startup = buildToastNotice(
    warning({
      code: 'mcp_server_startup_failed',
      severity: 'error',
      message: 'Connector "docs" failed to start: Check ~/.codex/config.toml.',
    })
  )
  assert.equal(startup.title, 'Codex connector issue')
  const auth = buildToastNotice(warning({ code: 'mcp_server_auth_required', message: 'Connector "docs" needs you to sign in again.' }))
  assert.equal(auth.title, 'Codex connector issue')
})

test('config warning is parsed into title, summary and a path/setting detail', () => {
  const toast = buildToastNotice(warning({ code: 'config_warning', message: CONFIG_MESSAGE }))
  assert.equal(toast.title, 'Codex config warning')
  assert.equal(toast.severity, 'warning')
  assert.equal(
    toast.summary.map((s) => s.text).join(''),
    'Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.'
  )
  assert.equal(toast.details.length, 1)
  const [detail] = toast.details
  assert.equal(detail!.scope, 'user')
  assert.equal(detail!.path, '/Users/example/.codex/config.toml')
  assert.equal(detail!.displayPath, '~/.codex/config.toml')
  assert.deepEqual(detail!.segments, [
    { text: 'features.child_agents_md', code: true },
    { text: ' is ignored.', code: false },
  ])
})

test('identical messages dedupe across codes and whitespace; dismissed keys are filtered', () => {
  const a = warning({ code: 'config_warning', message: CONFIG_MESSAGE })
  const b = warning({ code: 'provider_warning', message: CONFIG_MESSAGE.replace('\n  ', '\n') })
  assert.equal(noticeKey(a), noticeKey(b))
  const other = warning({ code: 'deprecation_notice', message: '`foo` is deprecated.' })
  const retry = warning({ code: 'provider_auto_retry', message: 'Retrying…' })

  const visible = selectToastNotices([a, retry, other, b], new Set())
  assert.equal(visible.length, 2)
  assert.deepEqual(visible.map((t) => t.code), ['deprecation_notice', 'provider_warning'])

  const afterDismiss = selectToastNotices([a, other, b], new Set([noticeKey(a)]))
  assert.deepEqual(afterDismiss.map((t) => t.code), ['deprecation_notice'])
})

test('dismissals persist by content key, survive reload, and are capped', () => {
  const storage = memoryStorage()
  const key = noticeKey(warning({ message: CONFIG_MESSAGE }))
  persistDismissedNotice(storage, key)
  persistDismissedNotice(storage, key)
  assert.deepEqual(readDismissedNotices(storage), [key])
  // A "new session" reading the same storage still hides it.
  const reloaded = new Set(readDismissedNotices(storage))
  assert.equal(selectToastNotices([warning({ code: 'config_warning', message: CONFIG_MESSAGE })], reloaded).length, 0)

  for (let i = 0; i < 250; i += 1) persistDismissedNotice(storage, `notice:${i}`)
  assert.equal(readDismissedNotices(storage).length, 200)

  const corrupt = memoryStorage({ [DISMISSED_NOTICES_STORAGE_KEY]: '{not json' })
  assert.deepEqual(readDismissedNotices(corrupt), [])
  assert.deepEqual(readDismissedNotices(null), [])
})

test('only info toasts auto-dismiss', () => {
  assert.equal(toastAutoDismissMs('info'), 5000)
  assert.equal(toastAutoDismissMs('warning'), 8000)
  assert.equal(toastAutoDismissMs('error'), 10000)
})
