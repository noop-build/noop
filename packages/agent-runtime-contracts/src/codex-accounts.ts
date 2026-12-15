export type CodexQuotaWindow = {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}
export type CodexQuotaBucket = {
  limitId: string
  limitName: string | null
  primary: CodexQuotaWindow | null
  secondary: CodexQuotaWindow | null
  reached: string | null
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null
}
export type CodexQuota = {
  fetchedAt: string
  buckets: CodexQuotaBucket[]
  error: string | null
}
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null
const string = (value: unknown) => typeof value === 'string' ? value : null
function window(value: unknown): CodexQuotaWindow | null {
  if (!record(value) || number(value.usedPercent) === null) return null
  return { usedPercent: Math.max(0, Math.min(100, value.usedPercent as number)),
    windowDurationMins: number(value.windowDurationMins), resetsAt: number(value.resetsAt) }
}
export function parseCodexQuota(value: unknown, previous?: CodexQuota | null): CodexQuota {
  if (!record(value)) throw new Error('Invalid Codex quota response.')
  const source = record(value.rateLimitsByLimitId) ? value.rateLimitsByLimitId
    : record(value.rateLimits) ? { [string(value.rateLimits.limitId) ?? 'codex']: value.rateLimits } : null
  if (!source) throw new Error('Codex did not return account limits.')
  const buckets = new Map(previous?.buckets.map(bucket => [bucket.limitId, bucket]) ?? [])
  for (const [id, raw] of Object.entries(source)) {
    if (!record(raw)) continue
    const limitId = string(raw.limitId) ?? id
    buckets.set(limitId, { limitId, limitName: string(raw.limitName),
      primary: window(raw.primary), secondary: window(raw.secondary),
      reached: string(raw.rateLimitReachedType) ?? (raw.spendControlReached === true ? 'spendControl' : null),
      credits: record(raw.credits) ? { hasCredits: raw.credits.hasCredits === true,
        unlimited: raw.credits.unlimited === true, balance: string(raw.credits.balance) } : null })
  }
  return { fetchedAt: new Date().toISOString(), buckets: [...buckets.values()], error: null }
}
/** When the account is usable again (ISO): the last reset among its full quota windows; null when no window is full or none says. */
export function codexQuotaResetsAt(quota: CodexQuota | null): string | null {
  if (!quota) return null
  const resets = quota.buckets
    .flatMap(bucket => [bucket.primary, bucket.secondary])
    .flatMap(window => (window && window.usedPercent >= 100 && window.resetsAt ? [window.resetsAt] : []))
  return resets.length ? new Date(Math.max(...resets) * 1000).toISOString() : null
}
export function codexLimitErrorCode(value: unknown): string | null {
  if (!record(value)) return null
  const info = value.codexErrorInfo
  if (info === 'usageLimitExceeded') return 'codex_usage_limit'
  if (record(info) && Object.values(info).some(detail => record(detail) && detail.httpStatusCode === 429)) return 'codex_rate_limit'
  if (value.code === 'usage_limit_reached' || value.code === 'usage_limit_exceeded') return 'codex_usage_limit'
  if (value.code === 'rate_limit_exceeded' || value.code === 'rate_limit_error') return 'codex_rate_limit'
  return null
}
