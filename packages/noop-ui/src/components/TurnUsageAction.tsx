import { ChartNoAxesColumn, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { formatModelTokenCount } from '../harness-model-catalog'
import { shellCommandGroups, toolOperation } from '../shell-command-group'
import type { AgentTurn } from '../types'
import { MessageAction } from './ai-elements/message'
import { Button } from './ui/button'
import { usePortalContainer } from './ui/portal-container'

export function TurnUsageAction({ turn }: { turn: AgentTurn }) {
  const container = usePortalContainer()
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <MessageAction
          title="Token usage for this turn"
          label="Token usage for this turn"
          className="ucu:size-6 ucu:text-muted-foreground ucu:hover:text-foreground"
        >
          <ChartNoAxesColumn className="ucu:size-3.5" aria-hidden="true" />
        </MessageAction>
      </Dialog.Trigger>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="ucu:fixed ucu:inset-0 ucu:z-50 ucu:bg-black/45" />
        <Dialog.Content
          aria-describedby={undefined}
          className="ucu-root ucu:fixed ucu:top-1/2 ucu:left-1/2 ucu:z-50 ucu:flex ucu:max-h-[calc(100dvh-32px)] ucu:w-[min(560px,calc(100vw-32px))] ucu:-translate-x-1/2 ucu:-translate-y-1/2 ucu:flex-col ucu:rounded-xl ucu:border ucu:border-border ucu:bg-card ucu:text-card-foreground ucu:shadow-2xl ucu:outline-none"
        >
          <header className="ucu:flex ucu:items-center ucu:justify-between ucu:gap-3 ucu:px-5 ucu:pt-4">
            <Dialog.Title className="ucu:text-sm ucu:font-semibold">Token usage for this turn</Dialog.Title>
            <Dialog.Close asChild>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Close">
                <X className="ucu:size-4" />
              </Button>
            </Dialog.Close>
          </header>
          <div className="ucu:min-h-0 ucu:space-y-4 ucu:overflow-auto ucu:px-5 ucu:pt-3 ucu:pb-5 ucu:text-xs">
            <TurnUsageDetails turn={turn} />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

const tokenColumns = [
  ['inputTokens', 'Uncached input'],
  ['cachedInputTokens', 'Cache read'],
  ['cacheWriteInputTokens', 'Cache write'],
  ['outputTokens', 'Output'],
] as const

function TokenCount({ value }: { value: number }) {
  return <span title={value.toLocaleString()}>{formatModelTokenCount(value)}</span>
}

function TurnUsageDetails({ turn }: { turn: AgentTurn }) {
  const reports = turn.usageReports ?? []
  const wholeTurn = reports.find(report => report.scope === 'turn')
  const calls = reports.filter(report => report.scope === 'modelCall')
  const summary = wholeTurn ? [wholeTurn] : calls

  return (
    <>
      {summary.length ? (
        <div>
          <div className="ucu:flex ucu:items-baseline ucu:gap-1.5">
            <strong className="ucu:text-2xl ucu:font-semibold ucu:tabular-nums">
              <TokenCount value={summary.reduce((sum, report) => sum + report.tokens.totalTokens, 0)} />
            </strong>
            <span className="ucu:text-muted-foreground">tokens</span>
          </div>
          <dl className="ucu:mt-4 ucu:grid ucu:grid-cols-2 ucu:gap-x-4 ucu:gap-y-2 ucu:border-y ucu:border-border-subtle ucu:py-3 ucu:sm:grid-cols-4">
            {tokenColumns.map(([key, label]) => (
              <div key={key}>
                <dt className="ucu:text-muted-foreground">{label}</dt>
                <dd className="ucu:mt-0.5 ucu:font-medium ucu:tabular-nums">
                  <TokenCount value={summary.reduce((sum, report) => sum + report.tokens[key], 0)} />
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : <p className="ucu:text-muted-foreground">Token usage has not been reported for this turn.</p>}

      {calls.length > 0 && (
        <details>
          <summary className="ucu:cursor-pointer ucu:font-medium">Model calls ({calls.length})</summary>
          <div className="ucu:mt-2 ucu:overflow-x-auto">
            <table className="ucu:w-full ucu:text-right ucu:tabular-nums">
              <thead><tr>
                <th className="ucu:text-left">Call</th>
                {tokenColumns.map(([key, label]) => <th key={key}>{label}</th>)}
                <th>Total</th>
              </tr></thead>
              <tbody>{calls.map(({ tokens, tools }, i) => (
                <tr key={i}>
                  <th className="ucu:text-left">{i + 1}{tools?.length ? ` · ${tools.join(', ')}` : ''}</th>
                  {tokenColumns.map(([key]) => <td key={key}><TokenCount value={tokens[key]} /></td>)}
                  <td><TokenCount value={tokens.totalTokens} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </details>
      )}
      {calls.length > 0 ? <ModelCallToolTable calls={calls} /> : (
        <EstimatedToolTable
          items={turn.items}
          turnTokens={summary.reduce((sum, report) => sum + report.tokens.totalTokens, 0)}
        />
      )}
    </>
  )
}

const headerClass = 'ucu:font-normal'

function ModelCallToolTable({ calls }: { calls: NonNullable<AgentTurn['usageReports']> }) {
  const groups = new Map<string, { count: number; tokens: number }>()
  for (const { tools, tokens } of calls) {
    const label = [...new Set(tools)].sort().join(' + ') || 'No tool requested'
    const row = groups.get(label) ?? { count: 0, tokens: 0 }
    groups.set(label, { count: row.count + 1, tokens: row.tokens + tokens.totalTokens })
  }
  const rows = [...groups].sort(([a, x], [b, y]) => y.tokens - x.tokens || a.localeCompare(b))
  const total = rows.reduce((sum, [, row]) => sum + row.tokens, 0)
  return (
    <table className="ucu:w-full ucu:text-right ucu:tabular-nums">
      <caption className="ucu:pb-1.5 ucu:text-left ucu:font-medium">Model calls by tool</caption>
      <thead className="ucu:text-muted-foreground"><tr>
        <th className={`ucu:text-left ${headerClass}`}>Tool</th>
        <th className={headerClass}>Calls</th>
        <th className={headerClass}>Tokens</th>
        <th className={headerClass}>Share</th>
      </tr></thead>
      <tbody>{rows.map(([name, row]) => (
        <tr key={name}><th className={`ucu:text-left ${headerClass}`}>{name}</th><td>{row.count}</td>
          <td><TokenCount value={row.tokens} /></td>
          <td>{total ? `${Math.round(100 * row.tokens / total)}%` : '—'}</td></tr>
      ))}</tbody>
    </table>
  )
}

const utf8 = new TextEncoder()
// No tokenizer is available for these harnesses: ~4 UTF-8 bytes per token.
const bytesToTokens = (bytes: number) => Math.round(bytes / 4)

/**
 * Per-tool estimate for harnesses that report only a turn total. Each tool
 * call costs its arguments once as output and its result once as new input;
 * both are then re-read as context by every later call in the turn. The number
 * of later model calls is unknown, so later tool calls stand in for it.
 */
function EstimatedToolTable({ items, turnTokens }: { items: AgentTurn['items']; turnTokens: number }) {
  const toolItems = items.filter(item => item.type === 'commandExecution' || item.type === 'toolCall')
  const groups = new Map<string, { count: number; args: number; result: number; carried: number }>()
  toolItems.forEach((item, index) => {
    const command = item.type === 'commandExecution'
    const label = command ? shellCommandGroups(item.command).join(' + ') : toolOperation(item.tool.name)
    const argsText = command ? item.command : JSON.stringify(item.arguments ?? null)
    const args = bytesToTokens(utf8.encode(argsText).length)
    const result = bytesToTokens(item.resultTextBytes ?? 0)
    const row = groups.get(label) ?? { count: 0, args: 0, result: 0, carried: 0 }
    groups.set(label, {
      count: row.count + 1,
      args: row.args + args,
      result: row.result + result,
      carried: row.carried + (args + result) * (toolItems.length - 1 - index),
    })
  })
  if (!groups.size) return null
  const rowTotal = (row: { args: number; result: number; carried: number }) => row.args + row.result + row.carried
  const rows = [...groups].sort(([a, x], [b, y]) => rowTotal(y) - rowTotal(x) || a.localeCompare(b))
  const toolTokens = rows.reduce((sum, [, row]) => sum + rowTotal(row), 0)
  const total = Math.max(turnTokens, toolTokens)
  const share = (tokens: number) => `${Math.round(100 * tokens / total)}%`
  return (
    <table className="ucu:w-full ucu:text-right ucu:tabular-nums">
      <caption className="ucu:pb-1.5 ucu:text-left ucu:font-medium">
        Tool calls <span className="ucu:font-normal ucu:text-muted-foreground">· tokens estimated from text size</span>
      </caption>
      <thead className="ucu:text-muted-foreground"><tr>
        <th className={`ucu:text-left ${headerClass}`}>Tool</th>
        <th className={headerClass}>Calls</th>
        <th className={headerClass} title="Arguments the model wrote for the call (billed as output)">Args</th>
        <th className={headerClass} title="Text the tool returned (billed as new input)">Result</th>
        <th className={headerClass} title="Args and result re-read as context by later calls in this turn (mostly cache read)">Carried</th>
        <th className={headerClass}>Share</th>
      </tr></thead>
      <tbody>
        {rows.map(([name, row]) => (
          <tr key={name}><th className={`ucu:text-left ${headerClass}`}>{name}</th><td>{row.count}</td>
            <td><TokenCount value={row.args} /></td>
            <td><TokenCount value={row.result} /></td>
            <td><TokenCount value={row.carried} /></td>
            <td>{share(rowTotal(row))}</td></tr>
        ))}
        {turnTokens > toolTokens && (
          <tr className="ucu:text-muted-foreground"
            title="System prompt, tool definitions, conversation history, replies and reasoning">
            <th className={`ucu:text-left ${headerClass}`}>Everything else</th><td /><td /><td />
            <td><TokenCount value={turnTokens - toolTokens} /></td>
            <td>{share(turnTokens - toolTokens)}</td></tr>
        )}
      </tbody>
    </table>
  )
}
