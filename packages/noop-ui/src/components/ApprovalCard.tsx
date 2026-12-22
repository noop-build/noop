import {
  Bot,
  CheckCircle2,
  Clipboard,
  Eye,
  FilePen,
  Globe,
  KeyRound,
  Plug,
  Search,
  Send,
  ShieldCheck,
  ShieldQuestion,
  SquareTerminal,
  Wrench,
} from 'lucide-react'
import { useState } from 'react'
import { approvalCardModel } from '../approval-model'
import { CodeBlock } from './ai-elements/code-block'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { cn } from '../lib/utils'
import type { AgentApproval } from '../types'

export function ApprovalCard({
  approval,
  disabled,
  agentName,
  onRespond,
}: {
  approval: AgentApproval
  disabled: boolean
  /** Names the agent in the "Other" field; defaults to "the agent". */
  agentName?: string
  /** `message` is set when the user denied with their own instructions ("Other"). */
  onRespond: (choiceId: string, message?: string) => void
}) {
  const detail = approvalDetail(approval)
  const model = approvalCardModel(approval)
  // "Other" denies with the user's text: the harness's one-shot deny choice.
  const denyChoice =
    model.driverChoices.find((c) => c.decision === 'deny' && c.scope === 'once') ??
    model.driverChoices.find((c) => c.decision === 'deny')
  const [otherOpen, setOtherOpen] = useState(false)
  const [otherText, setOtherText] = useState('')
  const sendOther = () => {
    const message = otherText.trim()
    if (!denyChoice || !message || disabled) return
    onRespond(denyChoice.choiceId, message)
  }
  return (
    <Card
      as="section"
      data-testid="desktop-approval-request"
      aria-labelledby={`approval-${approval.approvalId}`}
      className="ucu-root ucu:mt-4 ucu:gap-3 ucu:border-warning ucu:bg-card/90 ucu:p-4"
    >
      <div className="ucu:grid ucu:grid-cols-[32px_minmax(0,1fr)] ucu:items-start ucu:gap-3">
        <span className="ucu:grid ucu:size-8 ucu:place-items-center ucu:rounded-md ucu:bg-warning-soft ucu:text-warning">
          {detail.icon}
        </span>
        <div className="ucu:min-w-0">
          <h2
            id={`approval-${approval.approvalId}`}
            className="ucu:text-sm ucu:font-semibold ucu:text-warning"
          >
            {detail.title}
          </h2>
          <p className="ucu:mt-1 ucu:text-xs ucu:leading-relaxed ucu:text-ink-secondary">
            {detail.reason}
          </p>
          {model.justification ? (
            <ApprovalJustification text={model.justification} />
          ) : null}
        </div>
      </div>
      {detail.command ? (
        <div className="ucu:ml-11 ucu:grid ucu:min-h-9 ucu:grid-cols-[minmax(0,1fr)_auto] ucu:items-center ucu:gap-2 ucu:rounded-md ucu:border ucu:bg-muted ucu:py-1 ucu:pr-1 ucu:pl-3">
          <code className="ucu:truncate ucu:text-xs ucu:text-foreground">
            {detail.command}
          </code>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Copy command"
            onClick={() => void navigator.clipboard.writeText(detail.command!)}
          >
            <Clipboard size={14} aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {detail.codePreview ? (
        <div className="ucu:ml-11 ucu:overflow-hidden ucu:rounded-md">
          <CodeBlock
            code={detail.codePreview.code}
            language={detail.codePreview.language}
            className="ucu:max-h-56 ucu:overflow-auto ucu:text-xs"
          />
        </div>
      ) : null}
      {detail.targetPath ? (
        <div className="ucu:ml-11 ucu:text-(length:--chat-text-xs) ucu:text-muted-foreground">
          Target: <code className="ucu:text-foreground">{detail.targetPath}</code>
        </div>
      ) : null}
      <div className="ucu:flex ucu:flex-wrap ucu:justify-end ucu:gap-2">
        {model.driverChoices.map((choice, index) => {
          const isPrimary =
            (choice.decision === 'allow' && choice.scope === 'session') ||
            (choice.decision === 'allow' &&
              index === 0 &&
              !model.driverChoices.some(
                (c) => c.decision === 'allow' && c.scope === 'session'
              ))
          return (
            <Button
              key={choice.choiceId}
              type="button"
              variant={isPrimary ? 'default' : 'outline'}
              size="sm"
              data-decision={choice.decision}
              data-primary={isPrimary}
              data-testid={`desktop-approval-${choice.choiceId}`}
              disabled={disabled}
              onClick={() => onRespond(choice.choiceId)}
              className={cn(
                choice.decision === 'deny' &&
                  'ucu:hover:border-destructive ucu:hover:text-destructive'
              )}
            >
              {choice.decision === 'allow' ? (
                <CheckCircle2 size={14} aria-hidden="true" />
              ) : null}
              {choice.label}
            </Button>
          )
        })}
        {denyChoice && !otherOpen ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="desktop-approval-other"
            disabled={disabled}
            onClick={() => setOtherOpen(true)}
          >
            Other
          </Button>
        ) : null}
      </div>
      {denyChoice && otherOpen ? (
        <div
          className="ucu:ml-11 ucu:grid ucu:grid-cols-[minmax(0,1fr)_auto] ucu:items-end ucu:gap-2"
          data-testid="desktop-approval-other-field"
        >
          <textarea
            autoFocus
            rows={2}
            value={otherText}
            placeholder={`Tell ${agentName ?? 'the agent'} what to do instead`}
            aria-label={`Tell ${agentName ?? 'the agent'} what to do instead`}
            disabled={disabled}
            className="ucu:min-h-9 ucu:w-full ucu:resize-y ucu:rounded-md ucu:border ucu:border-input ucu:bg-field ucu:px-2.5 ucu:py-2 ucu:text-xs ucu:text-foreground ucu:outline-none ucu:placeholder:text-muted-foreground ucu:focus-visible:border-ring ucu:focus-visible:ring-[3px] ucu:focus-visible:ring-ring/30 ucu:disabled:opacity-50"
            onChange={(event) => setOtherText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                sendOther()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setOtherOpen(false)
              }
            }}
          />
          <Button
            type="button"
            size="icon-sm"
            aria-label="Send"
            data-testid="desktop-approval-other-send"
            disabled={disabled || !otherText.trim()}
            onClick={sendOther}
          >
            <Send size={13} aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {model.rule ? (
        <div
          className="ucu:ml-11 ucu:flex ucu:flex-wrap ucu:items-center ucu:justify-end ucu:gap-x-2 ucu:gap-y-1 ucu:border-t ucu:border-border/60 ucu:pt-2.5 ucu:text-xs ucu:text-muted-foreground"
          data-testid="desktop-approval-rule"
        >
          <span className="ucu:mr-auto ucu:min-w-0">
            Always allow commands starting with{' '}
            <code className="ucu:rounded ucu:bg-muted ucu:px-1 ucu:py-0.5 ucu:text-foreground">
              {model.rule.prefix}
            </code>
          </span>
          {model.rule.projectChoiceId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="desktop-approval-rule-project"
              disabled={disabled}
              onClick={() => onRespond(model.rule!.projectChoiceId!)}
            >
              In this project
            </Button>
          ) : null}
          {model.rule.globalChoiceId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="desktop-approval-rule-global"
              disabled={disabled}
              onClick={() => onRespond(model.rule!.globalChoiceId!)}
            >
              In all projects
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  )
}

const JUSTIFICATION_COLLAPSE_CHARS = 140

/** The harness's reason for asking: one muted line, expandable when long. */
function ApprovalJustification({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const long = text.length > JUSTIFICATION_COLLAPSE_CHARS || text.includes('\n')
  return (
    <p
      className={cn(
        'ucu:mt-1 ucu:text-xs ucu:leading-relaxed ucu:whitespace-pre-wrap ucu:text-muted-foreground',
        long && !expanded && 'ucu:line-clamp-1'
      )}
      data-testid="desktop-approval-justification"
    >
      {long ? (
        <button
          type="button"
          className="ucu:mr-1 ucu:font-medium ucu:text-ink-secondary ucu:underline ucu:decoration-dotted ucu:underline-offset-2 ucu:hover:text-foreground"
          aria-expanded={expanded}
          title={expanded ? 'Collapse reason' : 'Show full reason'}
          onClick={() => setExpanded((value) => !value)}
        >
          Why:
        </button>
      ) : (
        <span className="ucu:mr-1 ucu:font-medium ucu:text-ink-secondary">Why:</span>
      )}
      {text}
    </p>
  )
}

/** Transcript marker for an approval a Noop "always allow" rule answered. */
export function RuleApprovalMarker({ approval }: { approval: AgentApproval }) {
  const detail = approvalDetail(approval)
  return (
    <div
      className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1.5 ucu:text-(length:--chat-text-xs) ucu:text-muted-foreground"
      data-testid="desktop-approval-auto-approved"
    >
      <ShieldCheck size={12} aria-hidden="true" className="ucu:shrink-0" />
      <span className="ucu:shrink-0">
        Auto-approved by rule{' '}
        <code className="ucu:text-ink-secondary">{approval.autoApprovedByRule}</code>
      </span>
      {detail.command ? (
        <code className="ucu:truncate ucu:opacity-80">· {detail.command}</code>
      ) : null}
    </div>
  )
}

function approvalDetail(approval: AgentApproval): {
  icon: React.ReactNode
  title: string
  reason: string
  command?: string
  targetPath?: string
  codePreview?: { code: string; language: 'diff' | 'python' | 'json' }
} {
  switch (approval.action.type) {
    case 'command':
      return {
        icon: <SquareTerminal size={17} />,
        title: 'Allow command?',
        reason: 'The agent wants to run a command in this workspace.',
        command: approval.action.command,
      }
    case 'fileChange': {
      const changes = approval.action.changes
      const paths = changes
        .map((c) => c.path.displayPath ?? c.path.relativePath)
        .filter((p): p is string => Boolean(p))
      const singleBaseName =
        paths.length === 1 ? paths[0]!.split(/[\\/]/).at(-1) : null
      const diffBlocks = changes
        .map((c) => {
          const p = c.path.displayPath ?? c.path.relativePath
          const preview = c.diff?.preview?.trim()
          if (!preview) return null
          return paths.length > 1 && p ? `# ${p}\n${preview}` : preview
        })
        .filter((d): d is string => Boolean(d))
      const combinedDiff = diffBlocks.join('\n\n').slice(0, 2400)

      return {
        icon: <FilePen size={17} />,
        title: singleBaseName
          ? `Allow editing ${singleBaseName}?`
          : 'Allow file changes?',
        reason:
          changes.length > 0
            ? `The agent wants to change ${changes.length} file${
                changes.length === 1 ? '' : 's'
              }.`
            : 'The agent wants to modify workspace files.',
        targetPath:
          paths.length === 1
            ? paths[0]
            : paths.length > 1
              ? paths.slice(0, 4).join(', ')
              : undefined,
        codePreview: combinedDiff
          ? { code: combinedDiff, language: 'diff' }
          : undefined,
      }
    }
    case 'networkAccess':
      return {
        icon: <Globe size={17} />,
        title: 'Allow network access?',
        reason: `The agent wants to connect to ${approval.action.host}.`,
      }
    case 'toolCall':
      return toolCallApprovalDetail(approval.action)
    case 'permissions':
      return {
        icon: <KeyRound size={17} />,
        title: 'Allow permissions?',
        reason: `Requested: ${approval.action.requestedCapabilities.join(', ')}`,
      }
    default:
      return {
        icon: <ShieldQuestion size={17} />,
        title: 'Approval required',
        reason: 'The agent needs permission to continue.',
      }
  }
}

function toolCallApprovalDetail(
  action: Extract<AgentApproval['action'], { type: 'toolCall' }>
): ReturnType<typeof approvalDetail> {
  const rawName = action.tool.name
  const display = action.tool.displayName ?? rawName
  const lower = rawName.toLowerCase()
  const args =
    typeof action.arguments === 'object' &&
    action.arguments !== null &&
    !Array.isArray(action.arguments)
      ? (action.arguments as Record<string, unknown>)
      : null

  if (rawName.startsWith('mcp__') || action.tool.namespace) {
    return {
      icon: <Plug size={17} />,
      title: `Allow ${display}?`,
      reason: 'The agent wants to invoke an MCP integration tool.',
      codePreview: args
        ? { code: JSON.stringify(args, null, 2).slice(0, 1200), language: 'json' }
        : undefined,
    }
  }

  const command =
    args && typeof args.command === 'string'
      ? args.command
      : args && typeof args.cmd === 'string'
        ? args.cmd
        : undefined
  if (
    command ||
    lower === 'bash' ||
    lower === 'shell' ||
    lower === 'terminal' ||
    lower === 'exec_command'
  ) {
    return {
      icon: <SquareTerminal size={17} />,
      title: 'Allow command?',
      reason: 'The agent wants to run a shell command in this workspace.',
      command: command ?? display,
    }
  }

  if (lower === 'execute_code' && args && typeof args.code === 'string') {
    return {
      icon: <SquareTerminal size={17} />,
      title: 'Allow Python script execution?',
      reason: 'The agent wants to execute a Python helper script.',
      codePreview: { code: args.code.slice(0, 1500), language: 'python' },
    }
  }

  const targetPath =
    args && typeof args.file_path === 'string'
      ? args.file_path
      : args && typeof args.path === 'string'
        ? args.path
        : undefined

  if (
    lower === 'edit' ||
    lower === 'multiedit' ||
    lower === 'write' ||
    lower === 'write_file' ||
    lower === 'patch' ||
    lower === 'strreplace' ||
    lower === 'apply_patch'
  ) {
    const oldText =
      args && typeof args.old_string === 'string'
        ? args.old_string
        : args && typeof args.oldText === 'string'
          ? args.oldText
          : null
    const newText =
      args && typeof args.new_string === 'string'
        ? args.new_string
        : args && typeof args.newText === 'string'
          ? args.newText
          : args && typeof args.content === 'string'
            ? args.content
            : null
    const diffLines = [
      ...(oldText ? oldText.split('\n').slice(0, 30).map((l) => `-${l}`) : []),
      ...(newText ? newText.split('\n').slice(0, 30).map((l) => `+${l}`) : []),
    ].join('\n')
    return {
      icon: <FilePen size={17} />,
      title: targetPath ? `Allow editing ${targetPath.split(/[\\/]/).at(-1)}?` : `Allow ${display}?`,
      reason: 'The agent wants to modify a workspace file.',
      targetPath,
      codePreview: diffLines ? { code: diffLines, language: 'diff' } : undefined,
    }
  }

  if (lower === 'read' || lower === 'read_file') {
    return {
      icon: <Eye size={17} />,
      title: `Allow reading ${targetPath?.split(/[\\/]/).at(-1) ?? display}?`,
      reason: 'The agent wants to read a file.',
      targetPath,
    }
  }

  if (lower === 'grep' || lower === 'glob' || lower === 'search_files') {
    return {
      icon: <Search size={17} />,
      title: `Allow ${display}?`,
      reason: 'The agent wants to search files.',
      targetPath,
    }
  }

  if (lower === 'webfetch' || lower === 'websearch' || lower === 'web_search' || lower.startsWith('browser_')) {
    return {
      icon: <Globe size={17} />,
      title: `Allow ${display}?`,
      reason: 'The agent wants to access a web resource.',
      targetPath: args && typeof args.url === 'string' ? args.url : undefined,
    }
  }

  if (lower === 'task' || lower === 'agent' || lower === 'delegate_task') {
    return {
      icon: <Bot size={17} />,
      title: `Allow subagent (${display})?`,
      reason: 'The agent wants to delegate work to a child agent.',
    }
  }

  return {
    icon: <Wrench size={17} />,
    title: `Allow ${display}?`,
    reason: 'The agent wants to call a tool.',
    targetPath,
    codePreview:
      args && Object.keys(args).length > 0
        ? { code: JSON.stringify(args, null, 2).slice(0, 1000), language: 'json' }
        : undefined,
  }
}
