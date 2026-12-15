import assert from 'node:assert/strict'
import test from 'node:test'
import { codexLimitErrorCode, parseCodexQuota } from './codex-accounts.js'

test('quota uses native buckets and merges account notifications', () => {
  const quota = parseCodexQuota({
    rateLimits: { primary: { usedPercent: 100 } },
    rateLimitsByLimitId: {
      codex: { primary: { usedPercent: 27, windowDurationMins: 300, resetsAt: 2_000_000_000 }, secondary: { usedPercent: 45, windowDurationMins: 10080 } },
      review: { primary: { usedPercent: 10 } },
    },
  })
  assert.equal(quota.buckets[0]!.primary!.usedPercent, 27)
  assert.equal(quota.buckets[0]!.primary!.resetsAt, 2_000_000_000)
  const updated = parseCodexQuota({ rateLimits: { limitId: 'codex', primary: { usedPercent: 100 } } }, quota)
  assert.equal(updated.buckets.length, 2)
})

test('only explicit native quota or HTTP 429 errors are classified as Codex limit errors', () => {
  assert.equal(codexLimitErrorCode({ codexErrorInfo: 'usageLimitExceeded' }), 'codex_usage_limit')
  assert.equal(codexLimitErrorCode({ codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } } }), 'codex_rate_limit')
  assert.equal(codexLimitErrorCode({ codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 500 } } }), null)
  assert.equal(codexLimitErrorCode({ codexErrorInfo: 'contextWindowExceeded' }), null)
  assert.equal(codexLimitErrorCode({ code: 'network_error', message: 'quota 429' }), null)
})
