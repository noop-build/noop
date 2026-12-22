import type { AgentItem, AgentTurn } from './types'

export type ActivityItem = Exclude<
  AgentItem,
  { type: 'userMessage' | 'agentMessage' | 'plan' | 'reasoning' }
>

export type SemanticActivityCategory =
  | 'read'
  | 'search'
  | 'listFiles'
  | 'command'
  | 'fileChange'
  | 'webSearch'
  | 'browser'
  | 'mcp'
  | 'subagent'
  | 'todoList'
  | 'question'
  | 'image'
  | 'other'

export type NormalizedDiffLine =
  | {
      kind: 'add' | 'del' | 'context'
      text: string
      oldLineNumber: number | null
      newLineNumber: number | null
    }
  | {
      kind: 'gap'
      text: ''
      oldLineNumber: null
      newLineNumber: null
    }

export type NormalizedEditFile = {
  path: string
  oldPath: string | null
  changeKind: 'added' | 'deleted' | 'renamed' | 'edited'
  added: number
  removed: number
  lines: NormalizedDiffLine[]
  gutterWidth: number
  truncated: boolean
}

export type NormalizedTaskStatus = 'pending' | 'in_progress' | 'completed'

export type NormalizedTaskItem = {
  content: string
  status: NormalizedTaskStatus
  activeForm?: string
}

export type NormalizedTaskList = {
  tasks: NormalizedTaskItem[]
  explanation?: string
}

export type OpenedPullRequest = {
  provider: 'github' | 'gitlab'
  url: string
  label: string
  number: number
}

export type WebSearchHit = {
  title: string
  url: string
}

export type McpIdentity = {
  server: string
  tool: string
}

const COMMAND_TOOL_NAMES = new Set([
  'bash',
  'shell',
  'powershell',
  'terminal',
  'process',
  'execute',
  'execute_code',
  'run_command',
  'run_shell_command',
  'shell_command',
  'exec_command',
  'run_terminal_cmd',
  'run_terminal_command',
  'exec',
  'local_shell',
])

const READ_TOOL_NAMES = new Set([
  'read',
  'read_file',
  'readfile',
  'readtoolcall',
  'skill',
  'skill_view',
  'skills_list',
  'feishu_doc_read',
])

const SEARCH_TOOL_NAMES = new Set([
  'grep',
  'glob',
  'search',
  'search_files',
  'session_search',
])

const LIST_TOOL_NAMES = new Set(['list', 'ls', 'list_dir', 'find'])

const EDIT_TOOL_NAMES = new Set([
  'edit',
  'multiedit',
  'write',
  'str_replace',
  'strreplace',
  'write_file',
  'patch',
  'apply_patch',
  'skill_manage',
  'diff',
])

const SUBAGENT_TOOL_NAMES = new Set([
  'task',
  'agent',
  'subagent',
  'delegate_task',
])

const TODO_TOOL_NAMES = new Set(['todowrite', 'update_plan', 'todo'])

const QUESTION_TOOL_NAMES = new Set([
  'askuserquestion',
  'question',
  'clarify',
  'request_user_input',
])

const WEB_TOOL_NAMES = new Set([
  'websearch',
  'web_search',
  'web search',
  'webfetch',
  'web_fetch',
  'web_extract',
])

const IMAGE_TOOL_NAMES = new Set(['vision_analyze', 'image_generate'])

const RASTER_IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i

const MAX_DIFF_LINES = 140

export function isActivityItem(item: AgentItem): item is ActivityItem {
  return !['userMessage', 'agentMessage', 'plan', 'reasoning'].includes(
    item.type
  )
}

export function isActiveItem(item: AgentItem): boolean {
  return item.status === 'inProgress' || item.status === 'pending'
}

export function isInterruptedItem(item: AgentItem): boolean {
  return item.status === 'interrupted'
}

export function isFailedItem(item: AgentItem): boolean {
  if (item.status === 'interrupted') return false
  if (item.status === 'failed' || item.status === 'declined') return true
  if (
    item.type === 'commandExecution' &&
    item.exitCode !== undefined &&
    item.exitCode !== 0
  ) {
    return true
  }
  if (item.type === 'toolCall') {
    if (item.output?.success === false) return true
    const exitCode = extractToolExitCode(item)
    if (exitCode !== undefined && exitCode !== 0) return true
  }
  return false
}

export function unwrapLoginShellCommand(raw: string): string {
  const trimmed = raw.trim()
  const match =
    /^(?:\/(?:usr\/)?(?:local\/)?bin\/)?(?:zsh|bash|sh|dash)\s+-(?:l?c|cl)\s+(['"])([\s\S]*)\1$/u.exec(
      trimmed
    )
  if (!match?.[2]) return trimmed
  const inner = match[2]
  if (match[1] === "'") {
    return inner.replaceAll("'\\''", "'").trim()
  }
  return inner.replaceAll('\\"', '"').replaceAll('\\\\', '\\').trim()
}

function isBrowserShellCommand(command: string | null | undefined): boolean {
  if (!command) return false
  const unwrapped = unwrapLoginShellCommand(command)
  return /(?:^|[;&|]\s*)(?:orca\s+browser|agent-browser|npx\s+playwright)\b/u.test(
    unwrapped
  )
}

/** The cloud sandbox's `browser` dynamic tool (one call per browser action). */
export function isSandboxBrowserTool(item: Extract<AgentItem, { type: 'toolCall' }>) {
  return item.tool.namespace === 'noop' && item.tool.name === 'browser'
}

/** "Browser · open example.com", "Browser · click", "Browser · screenshot". */
function describeSandboxBrowserCall(item: Extract<AgentItem, { type: 'toolCall' }>) {
  const args = normalizeRecordArgs(item.arguments)
  const action = typeof args?.action === 'string' ? args.action : 'use'
  let host: string | undefined
  if (action === 'open' && typeof args?.url === 'string') {
    try {
      host = new URL(args.url).host
    } catch {
      host = args.url
    }
  }
  return { verb: `Browser · ${action}`, target: host }
}

export function parseMcpToolIdentity(
  item: Extract<AgentItem, { type: 'toolCall' }>
): McpIdentity | null {
  const raw = item.tool.name.trim()
  if (raw.startsWith('mcp__')) {
    const rest = raw.slice('mcp__'.length)
    const sep = rest.indexOf('__')
    if (sep > 0) {
      return {
        server: item.tool.namespace ?? rest.slice(0, sep),
        tool: rest.slice(sep + 2) || raw,
      }
    }
    return { server: item.tool.namespace ?? 'mcp', tool: rest || raw }
  }
  if (item.toolCallKind === 'mcp' || item.tool.namespace) {
    return {
      server: item.tool.namespace ?? 'mcp',
      tool: item.tool.displayName ?? raw,
    }
  }
  return null
}

export function classifyActivityCategory(
  item: ActivityItem
): SemanticActivityCategory {
  if (item.type === 'commandExecution') {
    if (isBrowserShellCommand(item.command)) return 'browser'
    const kind = commandExecutionKind(item)
    if (kind === 'read') return 'read'
    if (kind === 'search') return 'search'
    if (kind === 'list') return 'listFiles'
    return 'command'
  }
  if (item.type === 'fileChange') return 'fileChange'
  if (item.type === 'webSearch') return 'webSearch'
  if (item.type === 'collaboration' || item.type === 'subagentActivity') {
    return 'subagent'
  }
  if (item.type === 'imageView' || item.type === 'imageGeneration') {
    return 'image'
  }
  if (item.type === 'toolCall') {
    if (isSandboxBrowserTool(item)) return 'browser'
    if (parseMcpToolIdentity(item) !== null) return 'mcp'
    const lower = item.tool.name.trim().toLowerCase()
    if (TODO_TOOL_NAMES.has(lower)) return 'todoList'
    if (QUESTION_TOOL_NAMES.has(lower)) return 'question'
    if (READ_TOOL_NAMES.has(lower)) return 'read'
    if (SEARCH_TOOL_NAMES.has(lower)) return 'search'
    if (LIST_TOOL_NAMES.has(lower)) return 'listFiles'
    if (EDIT_TOOL_NAMES.has(lower) || hasStructuredDiffData(item)) {
      return 'fileChange'
    }
    if (COMMAND_TOOL_NAMES.has(lower)) {
      const cmd = extractToolCommandInfo(item)?.command
      return isBrowserShellCommand(cmd) ? 'browser' : 'command'
    }
    if (SUBAGENT_TOOL_NAMES.has(lower)) return 'subagent'
    if (lower.startsWith('browser_')) return 'browser'
    if (WEB_TOOL_NAMES.has(lower)) return 'webSearch'
    if (IMAGE_TOOL_NAMES.has(lower)) return 'image'
  }
  return 'other'
}

const RUN_LIVE_COPY: Record<
  SemanticActivityCategory,
  { one: string; many: string }
> = {
  read: { one: 'Reading 1 file', many: 'Reading {n} files' },
  search: { one: 'Searching 1 time', many: 'Searching {n} times' },
  listFiles: { one: 'Listing 1 directory', many: 'Listing {n} directories' },
  command: { one: 'Running 1 command', many: 'Running {n} commands' },
  fileChange: { one: 'Editing 1 file', many: 'Editing {n} files' },
  webSearch: {
    one: 'Searching the web 1 time',
    many: 'Searching the web {n} times',
  },
  browser: { one: 'Using the browser', many: 'Using the browser {n} times' },
  mcp: { one: 'Using 1 integration', many: 'Using {n} integrations' },
  subagent: { one: 'Running 1 agent', many: 'Running {n} agents' },
  todoList: { one: 'Updating the plan', many: 'Updating the plan {n} times' },
  question: { one: 'Asking 1 question', many: 'Asking {n} questions' },
  image: { one: 'Inspecting 1 image', many: 'Inspecting {n} images' },
  other: { one: 'Using 1 tool', many: 'Using {n} tools' },
}

const RUN_SETTLED_COPY: Record<
  SemanticActivityCategory,
  { one: string; many: string }
> = {
  read: { one: 'Read 1 file', many: 'Read {n} files' },
  search: { one: 'Searched 1 time', many: 'Searched {n} times' },
  listFiles: { one: 'Listed 1 directory', many: 'Listed {n} directories' },
  command: { one: 'Ran 1 command', many: 'Ran {n} commands' },
  fileChange: { one: 'Edited 1 file', many: 'Edited {n} files' },
  webSearch: {
    one: 'Searched the web 1 time',
    many: 'Searched the web {n} times',
  },
  browser: { one: 'Used the browser', many: 'Used the browser {n} times' },
  mcp: { one: 'Used 1 integration', many: 'Used {n} integrations' },
  subagent: { one: 'Ran 1 agent', many: 'Ran {n} agents' },
  todoList: { one: 'Updated the plan', many: 'Updated the plan {n} times' },
  question: { one: 'Asked 1 question', many: 'Asked {n} questions' },
  image: { one: 'Inspected 1 image', many: 'Inspected {n} images' },
  other: { one: 'Used 1 tool', many: 'Used {n} tools' },
}

// Categories whose items have a meaningful target to name in the run title.
const NAMED_RUN_COPY: Partial<
  Record<
    SemanticActivityCategory,
    { live: string; settled: string; one: string; many: string }
  >
> = {
  read: { live: 'Reading', settled: 'Read', one: 'other file', many: 'other files' },
  fileChange: { live: 'Editing', settled: 'Edited', one: 'other file', many: 'other files' },
  listFiles: { live: 'Listing', settled: 'Listed', one: 'other directory', many: 'other directories' },
  search: { live: 'Searching for', settled: 'Searched for', one: 'more', many: 'more' },
  webSearch: {
    live: 'Searching the web for',
    settled: 'Searched the web for',
    one: 'more',
    many: 'more',
  },
}

/**
 * A search pattern as plain words for a run title: drops regex escapes, and
 * gives up (so the title falls back to a count) when it still reads as a regex.
 */
function plainSearchTarget(target: string | undefined): string | undefined {
  if (!target) return undefined
  const plain = target.replace(/\\(?=[^A-Za-z0-9])/g, '')
  return /[\\|^$*+?[\]{}]/.test(plain) ? undefined : plain
}

function clipTitle(text: string): string {
  return text.length > 88 ? `${text.slice(0, 87)}…` : text
}

/** One item named by its target, e.g. "Read runtime-host.ts" or "Searched for resubscribe". */
function describeRunItem(
  item: ActivityItem,
  category: SemanticActivityCategory,
  live: boolean
): string | undefined {
  const copy = NAMED_RUN_COPY[category]
  if (!copy) return undefined
  const label = describeActivityItem(item)
  const target =
    category === 'search' ? plainSearchTarget(label.target) : label.target
  if (!target) return undefined
  // The item's own verb ("Added", "Tried to read") only when its tense matches the run's.
  const verb =
    isActiveItem(item) !== live
      ? live
        ? copy.live
        : copy.settled
      : category === 'search' || category === 'webSearch'
        ? `${label.verb} for`
        : label.verb
  return clipTitle(`${verb} ${target}`)
}

/** A single-category run of several items: "Read runtime-host.ts and 2 other files". */
function describeSingleCategoryRun(
  items: readonly ActivityItem[],
  category: SemanticActivityCategory,
  live: boolean
): string | undefined {
  const copy = NAMED_RUN_COPY[category]
  if (!copy) return undefined
  let firstTarget: string | undefined
  let rest: number
  if (category === 'fileChange') {
    const paths = uniqueStrings(
      items.flatMap((item) => extractNormalizedEditFiles(item).map((f) => f.path))
    )
    firstTarget = basenameOf(paths[0])
    rest = paths.length - 1
  } else {
    const target = describeActivityItem(items[0]!).target
    firstTarget = category === 'search' ? plainSearchTarget(target) : target
    rest = items.length - 1
  }
  if (!firstTarget) return undefined
  const head = clipTitle(`${live ? copy.live : copy.settled} ${firstTarget}`)
  if (rest <= 0) return head
  return `${head} and ${rest} ${rest === 1 ? copy.one : copy.many}`
}

export function buildActivityRunSentence(
  items: readonly ActivityItem[],
  live: boolean
): string {
  if (items.length === 0) return ''

  // A lone command is titled by the model's own description of it. The raw
  // command line never reaches the title; it stays in the expanded row.
  if (items.length === 1) {
    const description = extractToolCommandDescription(items[0]!)
    if (description) return clipTitle(description)
  }

  const byCategory = new Map<SemanticActivityCategory, ActivityItem[]>()
  for (const item of items) {
    const category = classifyActivityCategory(item)
    const list = byCategory.get(category)
    if (list) list.push(item)
    else byCategory.set(category, [item])
  }

  if (byCategory.size === 1 && items.length > 1) {
    const named = describeSingleCategoryRun(items, [...byCategory.keys()][0]!, live)
    if (named) return named
  }

  const table = live ? RUN_LIVE_COPY : RUN_SETTLED_COPY
  const clauses = [...byCategory.entries()].map(([cat, catItems], index) => {
    const count = catItems.length
    const rendered =
      (count === 1 ? describeRunItem(catItems[0]!, cat, live) : undefined) ??
      (count === 1 ? table[cat].one : table[cat].many).replace(
        '{n}',
        String(count)
      )
    return index === 0
      ? rendered
      : `${rendered.charAt(0).toLowerCase()}${rendered.slice(1)}`
  })

  if (clauses.length === 1) return clauses[0]!
  if (clauses.length === 2) return `${clauses[0]} and ${clauses[1]}`
  return `${clauses.slice(0, -1).join(', ')}, and ${clauses.at(-1)}`
}

export type ActivityDisplayLabel = {
  verb: string
  target?: string
  fullTitle?: string
  badgeLabel?: string
  exitCode?: number
  durationText?: string
  mcp?: McpIdentity
}

export function describeActivityItem(item: ActivityItem): ActivityDisplayLabel {
  const active = isActiveItem(item)
  const failed = isFailedItem(item)
  const phase = <T extends string>(verbs: {
    running: T
    done: T
    failed?: T
  }): T => {
    if (active) return verbs.running
    if (failed && verbs.failed) return verbs.failed
    return verbs.done
  }

  const durationText =
    'durationMs' in item && item.durationMs !== undefined
      ? formatDuration(item.durationMs)
      : undefined

  switch (item.type) {
    case 'commandExecution': {
      const kind = commandExecutionKind(item)
      const unwrapped = unwrapLoginShellCommand(item.command)
      const exitCode = item.exitCode
      if (isBrowserShellCommand(unwrapped)) {
        return {
          verb: phase({ running: 'Using browser', done: 'Used browser' }),
          target: firstLine(unwrapped),
          fullTitle: unwrapped,
          badgeLabel: 'Browser',
          exitCode,
          durationText,
        }
      }
      if (kind === 'read') {
        const names = uniqueStrings(
          item.actions.map((a) =>
            a.type === 'read' ? (basenameOf(a.name) ?? '') : ''
          )
        )
        return {
          verb: phase({
            running: 'Reading',
            done: 'Read',
            failed: 'Tried to read',
          }),
          target: names.join(', ') || firstLine(unwrapped),
          fullTitle: unwrapped,
          badgeLabel: 'Read',
          exitCode,
          durationText,
        }
      }
      if (kind === 'search') {
        const searchAct = item.actions.find((a) => a.type === 'search')
        const query = searchAct?.type === 'search' ? searchAct.query : undefined
        return {
          verb: phase({
            running: 'Searching',
            done: 'Searched',
            failed: 'Tried to search',
          }),
          target: query ?? firstLine(unwrapped),
          fullTitle: unwrapped,
          badgeLabel: 'Search',
          exitCode,
          durationText,
        }
      }
      if (kind === 'list') {
        const listAct = item.actions.find((a) => a.type === 'listFiles')
        const dir =
          listAct?.type === 'listFiles'
            ? (listAct.path?.displayPath ?? listAct.path?.relativePath)
            : undefined
        return {
          verb: phase({
            running: 'Listing',
            done: 'Listed',
            failed: 'Tried to list',
          }),
          target: shortPath(dir) ?? firstLine(unwrapped),
          fullTitle: unwrapped,
          badgeLabel: 'List',
          exitCode,
          durationText,
        }
      }
      return {
        verb: phase({ running: 'Running', done: 'Ran' }),
        target: firstLine(unwrapped),
        fullTitle: unwrapped,
        badgeLabel: 'Bash',
        exitCode,
        durationText,
      }
    }
    case 'fileChange': {
      const kinds = uniqueStrings(item.changes.map((c) => c.changeKind))
      const verb =
        kinds.length === 1 && kinds[0] === 'add'
          ? phase({
              running: 'Creating',
              done: 'Added',
              failed: 'Tried to create',
            })
          : kinds.length === 1 && kinds[0] === 'delete'
            ? phase({
                running: 'Deleting',
                done: 'Deleted',
                failed: 'Tried to delete',
              })
            : kinds.length === 1 && kinds[0] === 'move'
              ? phase({
                  running: 'Renaming',
                  done: 'Renamed',
                  failed: 'Tried to rename',
                })
              : phase({
                  running: 'Editing',
                  done: 'Edited',
                  failed: 'Tried to edit',
                })
      const firstPath =
        item.changes[0]?.path.displayPath ?? item.changes[0]?.path.relativePath
      return {
        verb,
        target:
          item.changes.length === 1
            ? basenameOf(firstPath)
            : `${item.changes.length} files`,
        fullTitle: firstPath,
        badgeLabel: 'Diff',
        durationText,
      }
    }
    case 'toolCall': {
      const exitCode = extractToolExitCode(item)
      if (isSandboxBrowserTool(item)) {
        return { ...describeSandboxBrowserCall(item), exitCode, durationText }
      }
      const mcp = parseMcpToolIdentity(item)
      if (mcp) {
        const args = normalizeRecordArgs(item.arguments)
        const argPreview = primaryToolArg(args)
        return {
          verb: phase({ running: 'Calling', done: 'Called', failed: 'Tried' }),
          target: argPreview,
          mcp,
          badgeLabel: 'MCP',
          exitCode,
          durationText,
        }
      }
      const semantic = describeSemanticToolCall(item, phase)
      return {
        ...semantic,
        exitCode,
        durationText,
      }
    }
    case 'webSearch':
      return {
        verb: phase({
          running: 'Searching the web',
          done: 'Searched the web',
          failed: 'Tried to search the web',
        }),
        target: item.query ?? item.action,
        badgeLabel: 'Web',
        durationText,
      }
    case 'imageView':
      return {
        verb: phase({
          running: 'Viewing image',
          done: 'Viewed image',
          failed: 'Tried to view image',
        }),
        target: item.content.name ?? item.content.mediaType,
        badgeLabel: 'Image',
        durationText,
      }
    case 'imageGeneration':
      return {
        verb: phase({
          running: 'Generating image',
          done: 'Generated image',
          failed: 'Tried to generate image',
        }),
        target: item.prompt,
        badgeLabel: 'Image',
        durationText,
      }
    case 'sleep':
      return {
        verb: phase({ running: 'Waiting', done: 'Waited' }),
        target:
          item.reason ??
          (item.durationMs ? formatDuration(item.durationMs) : undefined),
        durationText,
      }
    case 'collaboration':
      return {
        verb: `Agent ${item.action}`,
        target: `${item.receiverThreadIds.length} worker${
          item.receiverThreadIds.length === 1 ? '' : 's'
        }`,
        badgeLabel: 'Subagent',
        durationText,
      }
    case 'subagentActivity':
      return {
        verb: 'Subagent',
        target: item.graphPath ?? item.activityKind,
        badgeLabel: 'Subagent',
        durationText,
      }
    case 'hookPrompt':
      return { verb: 'Hook prompt', durationText }
    case 'reviewMode':
      return { verb: `Review ${item.transition}`, durationText }
    case 'contextCompaction':
      return {
        verb: phase({
          running: 'Compacting context',
          done: 'Compacted context',
        }),
        target: item.coveredItemIds
          ? `${item.coveredItemIds.length} items`
          : undefined,
        durationText,
      }
    default: {
      const exhaustive: never = item
      return exhaustive
    }
  }
}

function skillFromPath(path?: string): string | undefined {
  const parts = path?.split(/[\\/]/).filter(Boolean)
  if (parts?.at(-1)?.toLowerCase() !== 'skill.md') return undefined
  const name = parts.at(-2)
  return name === '.' || name === '..' ? undefined : name
}

function toolSkillName(lower: string, args: Record<string, unknown>): string | undefined {
  if (lower === 'skill' || lower === 'skill_view') {
    return stringArg(args, ['skill', 'name', 'skillName', 'skill_name'])
      ?? skillFromPath(stringArg(args, ['path']))
  }
  if (['read', 'read_file', 'readfile', 'readtoolcall'].includes(lower)) {
    return skillFromPath(stringArg(args, ['file_path', 'filePath', 'path', 'file']))
  }
  return undefined
}

/** Only successful reads and skill calls count, even when the turn is folded. */
export function loadedSkills(items: readonly AgentItem[]): string[] {
  const names = new Set<string>()
  for (const item of items) {
    if (item.status !== 'completed' || item.error) continue
    if (item.type === 'toolCall') {
      const lower = item.tool.name.trim().toLowerCase()
      if (!READ_TOOL_NAMES.has(lower) || parseMcpToolIdentity(item) || isFailedItem(item) || item.output?.error) continue
      const name = toolSkillName(lower, normalizeRecordArgs(item.arguments))
      if (name) names.add(name)
    } else if (item.type === 'commandExecution' && !isFailedItem(item)) {
      for (const action of item.actions) {
        if (action.type !== 'read') continue
        const name = skillFromPath(action.path.relativePath)
          ?? skillFromPath(action.path.displayPath)
          ?? skillFromPath(action.name)
        if (name) names.add(name)
      }
    }
  }
  return [...names]
}

function describeSemanticToolCall(
  item: Extract<AgentItem, { type: 'toolCall' }>,
  phase: <T extends string>(verbs: { running: T; done: T; failed?: T }) => T
): Omit<ActivityDisplayLabel, 'exitCode' | 'durationText'> {
  const args = normalizeRecordArgs(item.arguments)
  const rawName = item.tool.name.trim()
  const lower = rawName.toLowerCase()

  if (TODO_TOOL_NAMES.has(lower)) {
    const list = extractNormalizedTaskList(item)
    const countLabel = list
      ? `${list.tasks.filter((t) => t.status === 'completed').length}/${list.tasks.length} tasks`
      : undefined
    return {
      verb: phase({
        running: 'Updating the plan',
        done: 'Updated the plan',
        failed: 'Tried to update plan',
      }),
      target: countLabel,
      badgeLabel: 'Plan',
    }
  }

  if (QUESTION_TOOL_NAMES.has(lower)) {
    const qText = extractQuestionSummary(args)
    return {
      verb: phase({
        running: 'Waiting for answer',
        done: 'Asked question',
        failed: 'Question cancelled',
      }),
      target: qText,
      badgeLabel: 'Question',
    }
  }

  const skillName = toolSkillName(lower, args)
  if (skillName) {
    return {
      verb: isInterruptedItem(item) ? 'Tried to load skill' : phase({
        running: 'Loading skill',
        done: 'Loaded skill',
        failed: 'Tried to load skill',
      }),
      target: skillName,
      fullTitle: stringArg(args, ['file_path', 'filePath', 'path', 'file']),
      badgeLabel: 'Skill',
    }
  }
  if (lower === 'skills_list') {
    return {
      verb: phase({ running: 'Listing skills', done: 'Listed skills', failed: 'Tried to list skills' }),
      target: stringArg(args, ['category']),
      badgeLabel: 'Skill',
    }
  }

  if (READ_TOOL_NAMES.has(lower)) {
    const filePath = stringArg(args, ['file_path', 'filePath', 'path', 'file'])
    return {
      verb: phase({
        running: 'Reading',
        done: 'Read',
        failed: 'Tried to read',
      }),
      target: basenameOf(filePath) ?? item.tool.displayName,
      fullTitle: filePath,
      badgeLabel: 'Read',
    }
  }

  if (SEARCH_TOOL_NAMES.has(lower)) {
    const pattern = stringArg(args, ['pattern', 'query', 'regex', 'glob_pattern'])
    const badge = lower === 'glob' ? 'Glob' : lower === 'session_search' ? 'Memory' : 'Search'
    return {
      verb: phase({
        running: 'Searching',
        done: 'Searched',
        failed: 'Tried to search',
      }),
      target: pattern ?? shortPath(stringArg(args, ['path', 'target_directory'])),
      badgeLabel: badge,
    }
  }

  if (LIST_TOOL_NAMES.has(lower)) {
    const dir = stringArg(args, ['path', 'directory', 'target_directory'])
    return {
      verb: phase({
        running: 'Listing',
        done: 'Listed',
        failed: 'Tried to list',
      }),
      target: shortPath(dir) ?? '.',
      fullTitle: dir,
      badgeLabel: 'List',
    }
  }

  if (EDIT_TOOL_NAMES.has(lower) || hasStructuredDiffData(item)) {
    const editFiles = extractNormalizedEditFiles(item)
    const firstFile = editFiles[0]
    const filePath =
      firstFile?.path ??
      stringArg(args, ['file_path', 'filePath', 'path', 'notebook_path'])
    const writeLike =
      lower === 'write' ||
      lower === 'write_file' ||
      firstFile?.changeKind === 'added'
    return {
      verb: writeLike
        ? phase({
            running: 'Writing',
            done: firstFile?.changeKind === 'added' ? 'Added' : 'Wrote',
            failed: 'Tried to write',
          })
        : phase({
            running: 'Editing',
            done: 'Edited',
            failed: 'Tried to edit',
          }),
      target:
        editFiles.length > 1
          ? `${editFiles.length} files`
          : (basenameOf(filePath) ?? item.tool.displayName),
      fullTitle: filePath,
      badgeLabel: lower === 'skill_manage' ? 'Skill' : writeLike ? 'Write' : 'Edit',
    }
  }

  if (lower === 'execute_code') {
    const code = stringArg(args, ['code', 'script'])
    return {
      verb: phase({ running: 'Running Python', done: 'Ran Python' }),
      target: code ? firstLine(code) : item.tool.displayName,
      fullTitle: code,
      badgeLabel: 'Python',
    }
  }

  if (COMMAND_TOOL_NAMES.has(lower)) {
    const info = extractToolCommandInfo(item)
    const unwrapped = info ? unwrapLoginShellCommand(info.command) : undefined
    if (isBrowserShellCommand(unwrapped)) {
      return {
        verb: phase({ running: 'Using browser', done: 'Used browser' }),
        target: unwrapped ? firstLine(unwrapped) : rawName,
        fullTitle: unwrapped,
        badgeLabel: 'Browser',
      }
    }
    return {
      verb: phase({ running: 'Running', done: 'Ran' }),
      target: unwrapped ? firstLine(unwrapped) : (item.tool.displayName ?? rawName),
      fullTitle: unwrapped,
      badgeLabel: lower === 'powershell' ? 'PowerShell' : 'Bash',
    }
  }

  if (SUBAGENT_TOOL_NAMES.has(lower)) {
    const desc = stringArg(args, ['description', 'goal', 'task', 'prompt', 'role'])
    return {
      verb: 'Subagent',
      target: desc ? firstLine(desc).slice(0, 72) : (item.tool.displayName ?? rawName),
      badgeLabel: 'Subagent',
    }
  }

  if (lower.startsWith('browser_')) {
    const urlOrSel = stringArg(args, ['url', 'selector', 'question'])
    return {
      verb: phase({
        running: 'Using the browser',
        done: 'Used the browser',
        failed: 'Tried browser action',
      }),
      target: urlOrSel
        ? stripProtocol(urlOrSel)
        : rawName.replace(/^browser_/, ''),
      fullTitle: urlOrSel,
      badgeLabel: 'Browser',
    }
  }

  if (WEB_TOOL_NAMES.has(lower)) {
    const isFetch =
      lower === 'webfetch' || lower === 'web_fetch' || lower === 'web_extract'
    if (isFetch) {
      const url = extractUrlFromArgs(args)
      return {
        verb: phase({
          running: 'Fetching',
          done: 'Fetched',
          failed: 'Tried to fetch',
        }),
        target: url ? stripProtocol(url) : (item.tool.displayName ?? rawName),
        fullTitle: url,
        badgeLabel: 'Fetch',
      }
    }
    const query = stringArg(args, ['query', 'q', 'search_query'])
    return {
      verb: phase({
        running: 'Searching the web',
        done: 'Searched the web',
        failed: 'Tried to search the web',
      }),
      target: query ?? item.tool.displayName,
      badgeLabel: 'Web',
    }
  }

  if (lower === 'memory') {
    const action = stringArg(args, ['action']) ?? 'update'
    const target = stringArg(args, ['target']) ?? 'memory'
    return {
      verb: phase({
        running: 'Updating memory',
        done: `Memory ${action}`,
        failed: 'Tried memory update',
      }),
      target,
      badgeLabel: 'Memory',
    }
  }

  return {
    verb: phase({ running: 'Calling', done: 'Called', failed: 'Tried' }),
    target: primaryToolArg(args) ?? item.tool.displayName ?? rawName,
    badgeLabel: 'Tool',
  }
}

export function extractToolCommandInfo(
  item: Extract<AgentItem, { type: 'toolCall' }>
): { command: string; language: 'bash' | 'python' | 'powershell' } | null {
  const lower = item.tool.name.trim().toLowerCase()
  const args = normalizeRecordArgs(item.arguments)
  if (lower === 'execute_code') {
    const code = stringArg(args, ['code', 'script'])
    return code ? { command: code, language: 'python' } : null
  }
  if (!COMMAND_TOOL_NAMES.has(lower)) return null
  const strCmd = stringArg(args, ['command', 'cmd', 'script'])
  if (strCmd) {
    return {
      command: unwrapLoginShellCommand(strCmd),
      language: lower === 'powershell' ? 'powershell' : 'bash',
    }
  }
  const arrCmd = args.cmd ?? args.command
  if (Array.isArray(arrCmd) && arrCmd.every((p) => typeof p === 'string')) {
    return {
      command: unwrapLoginShellCommand(arrCmd.join(' ')),
      language: lower === 'powershell' ? 'powershell' : 'bash',
    }
  }
  return null
}

/** The model-written one-line `description` of a command tool call (Claude Code Bash). */
export function extractToolCommandDescription(
  item: ActivityItem
): string | undefined {
  if (item.type !== 'toolCall') return undefined
  if (!COMMAND_TOOL_NAMES.has(item.tool.name.trim().toLowerCase())) {
    return undefined
  }
  const description = stringArg(normalizeRecordArgs(item.arguments), [
    'description',
  ])
  return description ? firstLine(description) : undefined
}

export function extractToolExitCode(
  item: Extract<AgentItem, { type: 'toolCall' }>
): number | undefined {
  for (const entry of item.output?.content ?? []) {
    if (entry.type === 'data' && isRecord(entry.value)) {
      if (
        entry.value.type === 'commandMeta' &&
        typeof entry.value.exitCode === 'number'
      ) {
        return entry.value.exitCode
      }
      if (typeof entry.value.exitCode === 'number') {
        return entry.value.exitCode
      }
    }
  }
  return undefined
}

/**
 * Why a tool call failed. The sandbox browser reports its reason inside the
 * result text ({"ok":false,"error":...,"message":...}), not as an item error.
 */
export function extractToolErrorMessage(
  item: Extract<AgentItem, { type: 'toolCall' }>
): string | undefined {
  const message = (item.output?.error ?? item.error)?.message
  if (message || !isSandboxBrowserTool(item) || !isFailedItem(item)) return message
  try {
    const result = JSON.parse(extractToolPlainOutput(item)) as unknown
    if (isRecord(result) && typeof result.message === 'string' && result.message) return result.message
  } catch {}
  return 'The browser action failed without a reason.'
}

export function extractToolPlainOutput(
  item: Extract<AgentItem, { type: 'toolCall' }>
): string {
  const parts: string[] = []
  for (const content of item.output?.content ?? []) {
    if (content.type === 'text') {
      if (content.text.trim()) parts.push(content.text)
      continue
    }
    if (content.type === 'data') {
      if (
        isRecord(content.value) &&
        (content.value.type === 'diff' ||
          content.value.type === 'commandMeta' ||
          content.value.type === 'terminal')
      ) {
        continue
      }
      parts.push(
        typeof content.value === 'string'
          ? content.value
          : JSON.stringify(content.value, null, 2)
      )
      continue
    }
    if (content.type === 'resource') {
      parts.push(content.artifactRef)
      continue
    }
    parts.push(content.content.name ?? content.content.artifactRef)
  }
  return parts.join('\n\n')
}

export function extractNormalizedTaskList(
  item: Extract<AgentItem, { type: 'toolCall' }>
): NormalizedTaskList | null {
  const lower = item.tool.name.trim().toLowerCase()
  if (!TODO_TOOL_NAMES.has(lower)) return null
  const args = normalizeRecordArgs(item.arguments)
  const rawEntries = Array.isArray(args.todos)
    ? args.todos
    : Array.isArray(args.plan)
      ? args.plan
      : null

  if (rawEntries) {
    const tasks: NormalizedTaskItem[] = []
    for (const entry of rawEntries) {
      if (!isRecord(entry)) continue
      const content = stringArg(entry, ['content', 'step', 'title', 'id'])
      if (!content) continue
      const rawStatus = String(entry.status ?? 'pending')
      const status: NormalizedTaskStatus =
        rawStatus === 'completed'
          ? 'completed'
          : rawStatus === 'in_progress' || rawStatus === 'inProgress'
            ? 'in_progress'
            : 'pending'
      const activeForm = stringArg(entry, ['activeForm'])
      tasks.push({
        content,
        status,
        ...(activeForm ? { activeForm } : {}),
      })
    }
    if (rawEntries.length === 0 || tasks.length > 0) {
      const explanation = stringArg(args, ['explanation'])
      return { tasks, ...(explanation ? { explanation } : {}) }
    }
  }

  // Fallback for Hermes formatted markdown output (`- ✅ task`, `- 🔄 task`, `- ⏳ task`).
  const out = extractToolPlainOutput(item)
  if (out.includes('**Todo list**')) {
    const tasks: NormalizedTaskItem[] = []
    for (const rawLine of out.split('\n')) {
      const line = rawLine.trim()
      if (!line.startsWith('- ')) continue
      const body = line.slice(2).trim()
      if (body.startsWith('✅ ')) {
        tasks.push({ content: body.slice(2).trim(), status: 'completed' })
      } else if (body.startsWith('🔄 ')) {
        tasks.push({ content: body.slice(2).trim(), status: 'in_progress' })
      } else if (body.startsWith('⏳ ') || body.startsWith('• ')) {
        tasks.push({ content: body.slice(2).trim(), status: 'pending' })
      }
    }
    if (tasks.length > 0) return { tasks }
  }

  return null
}

function hasStructuredDiffData(
  item: Extract<AgentItem, { type: 'toolCall' }>
): boolean {
  return (
    item.output?.content.some(
      (entry) =>
        entry.type === 'data' &&
        isRecord(entry.value) &&
        entry.value.type === 'diff'
    ) ?? false
  )
}

export function extractNormalizedEditFiles(
  item: ActivityItem
): NormalizedEditFile[] {
  if (item.type === 'fileChange') {
    const files: NormalizedEditFile[] = []
    for (const change of item.changes) {
      const displayPath = change.path.displayPath ?? change.path.relativePath
      const previousPath = change.movedFrom
        ? (change.movedFrom.displayPath ?? change.movedFrom.relativePath)
        : null
      const changeKind: NormalizedEditFile['changeKind'] =
        change.changeKind === 'add'
          ? 'added'
          : change.changeKind === 'delete'
            ? 'deleted'
            : change.changeKind === 'move'
              ? 'renamed'
              : 'edited'
      const parsed = change.diff?.preview
        ? parseUnifiedPatchLines(change.diff.preview, changeKind)
        : { lines: [], truncated: false }
      files.push(
        finalizeEditFile({
          path: displayPath,
          oldPath: previousPath,
          changeKind,
          lines: parsed.lines,
          truncated: parsed.truncated || Boolean(change.diff?.truncated),
        })
      )
    }
    if (
      files.every((f) => f.lines.length === 0) &&
      item.aggregateDiff?.preview
    ) {
      const aggFiles = parseMultiFilePatch(item.aggregateDiff.preview)
      if (aggFiles.length > 0) return aggFiles
    }
    return files
  }

  if (item.type !== 'toolCall') return []

  // 1. Structured ACP diff blocks (Hermes patch/write_file/skill_manage, OpenCode ACP).
  const acpDiffFiles: NormalizedEditFile[] = []
  for (const entry of item.output?.content ?? []) {
    if (
      entry.type === 'data' &&
      isRecord(entry.value) &&
      entry.value.type === 'diff' &&
      typeof entry.value.path === 'string'
    ) {
      const oldText =
        typeof entry.value.oldText === 'string' ? entry.value.oldText : null
      const newText =
        typeof entry.value.newText === 'string' ? entry.value.newText : ''
      const diffed =
        oldText === null
          ? wholeFileDiffLines(newText, 'add')
          : diffTextPair(oldText, newText, true)
      acpDiffFiles.push(
        finalizeEditFile({
          path: entry.value.path,
          oldPath: null,
          changeKind: oldText === null ? 'added' : 'edited',
          lines: diffed.lines,
          truncated: diffed.truncated,
        })
      )
    }
  }
  if (acpDiffFiles.length > 0) return acpDiffFiles

  const lower = item.tool.name.trim().toLowerCase()
  if (!EDIT_TOOL_NAMES.has(lower)) return []
  const args = normalizeRecordArgs(item.arguments)
  const targetPath =
    stringArg(args, ['file_path', 'filePath', 'path', 'notebook_path']) ??
    'file'

  // 2. MultiEdit (`edits: [{ old_string, new_string }]`).
  if (lower === 'multiedit' && Array.isArray(args.edits)) {
    const lines: NormalizedDiffLine[] = []
    let truncated = false
    for (const rawEdit of args.edits) {
      if (!isRecord(rawEdit)) continue
      const oldStr = stringOrEmpty(rawEdit.old_string ?? rawEdit.oldString ?? rawEdit.oldText)
      const newStr = stringOrEmpty(rawEdit.new_string ?? rawEdit.newString ?? rawEdit.newText)
      if (oldStr === null && newStr === null) continue
      if (lines.length > 0) {
        lines.push({
          kind: 'gap',
          text: '',
          oldLineNumber: null,
          newLineNumber: null,
        })
      }
      const chunk = diffTextPair(oldStr ?? '', newStr ?? '', false)
      lines.push(...chunk.lines)
      truncated ||= chunk.truncated
      if (lines.length >= MAX_DIFF_LINES) {
        truncated = true
        break
      }
    }
    if (lines.length > 0) {
      return [
        finalizeEditFile({
          path: targetPath,
          oldPath: null,
          changeKind: 'edited',
          lines: lines.slice(0, MAX_DIFF_LINES),
          truncated,
        }),
      ]
    }
  }

  // 3. `apply_patch` envelope (`*** Begin Patch`) or unified `patch` / `diff` string.
  const patchText =
    typeof args.patch === 'string'
      ? args.patch
      : typeof args.diff === 'string'
        ? args.diff
        : typeof item.arguments === 'string' &&
            item.arguments.includes('*** Begin Patch')
          ? item.arguments
          : null
  if (patchText) {
    if (patchText.includes('*** Begin Patch')) {
      const beginFiles = parseBeginPatchEnvelope(patchText)
      if (beginFiles.length > 0) return beginFiles
    }
    const multi = parseMultiFilePatch(patchText, targetPath)
    if (multi.length > 0) return multi
  }

  // 4. Snippet pair (`old_string`/`oldString`/`oldText` -> `new_string`/`newString`/`newText`).
  const oldStr = stringOrEmpty(
    args.old_string ?? args.oldString ?? args.oldText ?? args.old
  )
  const newStr = stringOrEmpty(
    args.new_string ?? args.newString ?? args.newText ?? args.new
  )
  if (oldStr !== null || newStr !== null) {
    const diffed = diffTextPair(oldStr ?? '', newStr ?? '', false)
    if (diffed.lines.length > 0) {
      return [
        finalizeEditFile({
          path: targetPath,
          oldPath: null,
          changeKind: 'edited',
          lines: diffed.lines,
          truncated: diffed.truncated,
        }),
      ]
    }
  }

  // 5. Whole-file `Write` / `write_file` (`content` / `file_text`).
  const contentStr = stringOrEmpty(args.content ?? args.file_text)
  if (contentStr !== null) {
    const outText = extractToolPlainOutput(item)
    const created =
      /created successfully|new file/i.test(outText) ||
      args.command === 'create'
    const whole = wholeFileDiffLines(contentStr, 'add')
    return [
      finalizeEditFile({
        path: targetPath,
        oldPath: null,
        changeKind: created ? 'added' : 'edited',
        lines: whole.lines,
        truncated: whole.truncated,
      }),
    ]
  }

  return []
}

export type TurnDiffSummary = {
  files: NormalizedEditFile[]
  totalAdded: number
  totalRemoved: number
  truncated: boolean
}

export function summarizeTurnDiffs(items: readonly AgentItem[]): TurnDiffSummary | null {
  const byPath = new Map<string, NormalizedEditFile>()
  for (const item of items) {
    if (!isActivityItem(item)) continue
    if (isActiveItem(item) || isFailedItem(item) || isInterruptedItem(item)) {
      continue
    }
    for (const file of extractNormalizedEditFiles(item)) {
      const existing = byPath.get(file.path)
      if (!existing) {
        byPath.set(file.path, file)
      } else {
        const mergedLines: NormalizedDiffLine[] =
          existing.lines.length > 0 && file.lines.length > 0
            ? [
                ...existing.lines,
                {
                  kind: 'gap' as const,
                  text: '' as const,
                  oldLineNumber: null,
                  newLineNumber: null,
                },
                ...file.lines,
              ].slice(0, MAX_DIFF_LINES)
            : [...existing.lines, ...file.lines].slice(0, MAX_DIFF_LINES)
        byPath.set(file.path, {
          ...file,
          changeKind:
            existing.changeKind === 'added' && file.changeKind === 'edited'
              ? 'added'
              : file.changeKind,
          added: existing.added + file.added,
          removed: existing.removed + file.removed,
          lines: mergedLines,
          gutterWidth: Math.max(existing.gutterWidth, file.gutterWidth),
          truncated: existing.truncated || file.truncated,
        })
      }
    }
  }
  const files = [...byPath.values()]
  if (files.length === 0) return null
  let totalAdded = 0
  let totalRemoved = 0
  let truncated = false
  for (const f of files) {
    totalAdded += f.added
    totalRemoved += f.removed
    truncated ||= f.truncated
  }
  return { files, totalAdded, totalRemoved, truncated }
}

export function formatEditFilePatchCopy(file: NormalizedEditFile): string {
  return file.lines
    .filter((line): line is Exclude<NormalizedDiffLine, { kind: 'gap' }> => line.kind !== 'gap')
    .map(
      (line) =>
        `${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}${line.text}`
    )
    .join('\n')
}

export function extractViewedImagePaths(
  items: readonly ActivityItem[]
): Array<{ src: string; alt: string }> {
  const seen = new Set<string>()
  const out: Array<{ src: string; alt: string }> = []
  const push = (rawPath: string | undefined, alt: string) => {
    if (!rawPath) return
    const trimmed = rawPath.trim()
    if (!trimmed) return
    const src =
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('data:image/') ||
      trimmed.startsWith('file://')
        ? trimmed
        : trimmed.startsWith('/')
          ? `file://${encodeURI(trimmed)}`
          : null
    if (!src || seen.has(src)) return
    seen.add(src)
    out.push({ src, alt })
  }

  for (const item of items) {
    if (isActiveItem(item) || isFailedItem(item)) continue
    if (item.type === 'imageView') {
      const ref = item.content.name?.startsWith('/') && item.content.mediaType.startsWith('image/') ? item.content.name : item.content.artifactRef
      if (RASTER_IMAGE_EXT.test(ref) || ref.startsWith('http') || ref.startsWith('data:image/')) {
        push(ref, item.content.name ?? 'Viewed image')
      }
      continue
    }
    if (item.type === 'imageGeneration') {
      for (const outItem of item.outputs) {
        const ref = outItem.artifactRef
        if (
          RASTER_IMAGE_EXT.test(ref) ||
          ref.startsWith('http') ||
          ref.startsWith('data:image/')
        ) {
          push(ref, outItem.name ?? item.prompt ?? 'Generated image')
        }
      }
      continue
    }
    if (item.type === 'toolCall') {
      const cat = classifyActivityCategory(item)
      if (cat !== 'read') continue
      const args = normalizeRecordArgs(item.arguments)
      const p = stringArg(args, ['file_path', 'filePath', 'path'])
      if (p && p.startsWith('/') && RASTER_IMAGE_EXT.test(p)) {
        push(p, basenameOf(p) ?? 'Viewed image')
      }
    }
  }
  return out
}

export function extractWebSearchHits(
  item: Extract<AgentItem, { type: 'toolCall' | 'webSearch' }>
): WebSearchHit[] {
  if (item.type === 'webSearch') return []
  const text = extractToolPlainOutput(item)
  if (!text) return []
  const hits: WebSearchHit[] = []
  const seen = new Set<string>()
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    const bulletMatch = /^[•\-*]\s*(.+?)\s+—\s+(https?:\/\/\S+)$/.exec(line)
    if (bulletMatch?.[1] && bulletMatch[2]) {
      const url = bulletMatch[2].replace(/[),.;]+$/, '')
      if (!seen.has(url)) {
        seen.add(url)
        hits.push({ title: bulletMatch[1].trim(), url })
      }
      continue
    }
    const mdMatch = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/.exec(line)
    if (mdMatch?.[1] && mdMatch[2]) {
      const url = mdMatch[2]
      if (!seen.has(url)) {
        seen.add(url)
        hits.push({ title: mdMatch[1].trim(), url })
      }
    }
  }
  return hits.slice(0, 8)
}

export function extractTurnOpenedPullRequests(
  items: readonly AgentItem[]
): OpenedPullRequest[] {
  const seen = new Set<string>()
  const opened: OpenedPullRequest[] = []

  for (const item of items) {
    if (!isActivityItem(item) || isActiveItem(item)) continue
    let command = ''
    let output = ''
    if (item.type === 'commandExecution') {
      command = unwrapLoginShellCommand(item.command)
      output = item.output?.preview ?? ''
    } else if (item.type === 'toolCall') {
      const info = extractToolCommandInfo(item)
      if (!info) continue
      command = info.command
      output = extractToolPlainOutput(item)
    } else {
      continue
    }

    const runsGhCreate = /\bgh\s+pr\s+create\b/u.test(command)
    const runsGlabCreate = /\bglab\s+mr\s+create\b/u.test(command)
    if (!runsGhCreate && !runsGlabCreate) continue

    for (const match of output.matchAll(/https?:\/\/[^\s"'<>]+/gu)) {
      const url = match[0].replace(/[),.;]+$/, '')
      if (runsGhCreate) {
        const gh = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)/i.exec(
          url
        )
        if (gh?.[2] && gh[3] && gh[4]) {
          const number = Number.parseInt(gh[4], 10)
          const key = `github:${gh[2].toLowerCase()}/${gh[3].toLowerCase()}#${number}`
          if (!seen.has(key)) {
            seen.add(key)
            opened.push({
              provider: 'github',
              url,
              label: `${gh[2]}/${gh[3]}#${number}`,
              number,
            })
          }
        }
      }
      if (runsGlabCreate) {
        const gl = /^https?:\/\/([^/]+)\/(.+?)\/-\/merge_requests\/(\d+)/i.exec(
          url
        )
        if (gl?.[2] && gl[3]) {
          const number = Number.parseInt(gl[3], 10)
          const slug = gl[2]
          const key = `gitlab:${slug.toLowerCase()}!${number}`
          if (!seen.has(key)) {
            seen.add(key)
            opened.push({
              provider: 'gitlab',
              url,
              label: `${slug.split('/').at(-1)}!${number}`,
              number,
            })
          }
        }
      }
    }
  }

  return opened
}

// ---- Internal Helpers ----

function finalizeEditFile(input: {
  path: string
  oldPath: string | null
  changeKind: NormalizedEditFile['changeKind']
  lines: NormalizedDiffLine[]
  truncated: boolean
}): NormalizedEditFile {
  let added = 0
  let removed = 0
  let maxLineNo = 0
  for (const line of input.lines) {
    if (line.kind === 'add') added += 1
    else if (line.kind === 'del') removed += 1
    if (line.kind !== 'gap') {
      if (line.oldLineNumber && line.oldLineNumber > maxLineNo) {
        maxLineNo = line.oldLineNumber
      }
      if (line.newLineNumber && line.newLineNumber > maxLineNo) {
        maxLineNo = line.newLineNumber
      }
    }
  }
  const gutterWidth = maxLineNo > 0 ? Math.max(2, String(maxLineNo).length + 1) : 0
  return {
    path: input.path,
    oldPath: input.oldPath,
    changeKind: input.changeKind,
    added,
    removed,
    lines: input.lines,
    gutterWidth,
    truncated: input.truncated,
  }
}

function wholeFileDiffLines(
  text: string,
  kind: 'add' | 'del'
): { lines: NormalizedDiffLine[]; truncated: boolean } {
  if (!text) return { lines: [], truncated: false }
  const raw = text.split('\n')
  if (raw.at(-1) === '') raw.pop()
  const truncated = raw.length > MAX_DIFF_LINES
  const bounded = raw.slice(0, MAX_DIFF_LINES)
  return {
    lines: bounded.map((line, index) => ({
      kind,
      text: line,
      oldLineNumber: kind === 'del' ? index + 1 : null,
      newLineNumber: kind === 'add' ? index + 1 : null,
    })),
    truncated,
  }
}

function diffTextPair(
  oldText: string,
  newText: string,
  lineNumbersKnown: boolean
): { lines: NormalizedDiffLine[]; truncated: boolean } {
  const a = oldText ? oldText.split('\n') : []
  const b = newText ? newText.split('\n') : []
  if (a.length === 0 && b.length === 0) return { lines: [], truncated: false }

  // Small/medium LCS line diff so unchanged surrounding context stays readable.
  if (a.length * b.length <= 16_000) {
    const m = a.length
    const n = b.length
    const dp = new Uint16Array((m + 1) * (n + 1))
    const stride = n + 1
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * stride + j] =
          a[i] === b[j]
            ? (dp[(i + 1) * stride + (j + 1)] ?? 0) + 1
            : Math.max(
                dp[(i + 1) * stride + j] ?? 0,
                dp[i * stride + (j + 1)] ?? 0
              )
      }
    }
    const rawOps: Array<{
      kind: 'add' | 'del' | 'context'
      text: string
      oldNo: number | null
      newNo: number | null
    }> = []
    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        rawOps.push({
          kind: 'context',
          text: a[i]!,
          oldNo: lineNumbersKnown ? i + 1 : null,
          newNo: lineNumbersKnown ? j + 1 : null,
        })
        i++
        j++
      } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + (j + 1)] ?? 0)) {
        rawOps.push({
          kind: 'del',
          text: a[i]!,
          oldNo: lineNumbersKnown ? i + 1 : null,
          newNo: null,
        })
        i++
      } else {
        rawOps.push({
          kind: 'add',
          text: b[j]!,
          oldNo: null,
          newNo: lineNumbersKnown ? j + 1 : null,
        })
        j++
      }
    }
    while (i < m) {
      rawOps.push({
        kind: 'del',
        text: a[i]!,
        oldNo: lineNumbersKnown ? i + 1 : null,
        newNo: null,
      })
      i++
    }
    while (j < n) {
      rawOps.push({
        kind: 'add',
        text: b[j]!,
        oldNo: null,
        newNo: lineNumbersKnown ? j + 1 : null,
      })
      j++
    }

    // Fold long runs of unchanged context (> 3 lines around changes) into gap markers.
    const keep = new Uint8Array(rawOps.length)
    const contextRadius = 3
    for (let idx = 0; idx < rawOps.length; idx++) {
      if (rawOps[idx]!.kind !== 'context') {
        const start = Math.max(0, idx - contextRadius)
        const end = Math.min(rawOps.length - 1, idx + contextRadius)
        for (let k = start; k <= end; k++) keep[k] = 1
      }
    }
    const folded: NormalizedDiffLine[] = []
    let skipping = false
    for (let idx = 0; idx < rawOps.length; idx++) {
      if (!keep[idx]) {
        if (!skipping && folded.length > 0) {
          folded.push({
            kind: 'gap',
            text: '',
            oldLineNumber: null,
            newLineNumber: null,
          })
        }
        skipping = true
        continue
      }
      skipping = false
      const op = rawOps[idx]!
      folded.push({
        kind: op.kind,
        text: op.text,
        oldLineNumber: op.oldNo,
        newLineNumber: op.newNo,
      })
    }
    if (folded.at(-1)?.kind === 'gap') folded.pop()
    const truncated = folded.length > MAX_DIFF_LINES
    return { lines: folded.slice(0, MAX_DIFF_LINES), truncated }
  }

  // Fallback for huge files: bounded delete + add preview.
  const delBounded = a.slice(0, Math.floor(MAX_DIFF_LINES / 2))
  const addBounded = b.slice(0, Math.floor(MAX_DIFF_LINES / 2))
  return {
    lines: [
      ...delBounded.map((text, idx) => ({
        kind: 'del' as const,
        text,
        oldLineNumber: lineNumbersKnown ? idx + 1 : null,
        newLineNumber: null,
      })),
      ...addBounded.map((text, idx) => ({
        kind: 'add' as const,
        text,
        oldLineNumber: null,
        newLineNumber: lineNumbersKnown ? idx + 1 : null,
      })),
    ],
    truncated: a.length > delBounded.length || b.length > addBounded.length,
  }
}

function parseUnifiedPatchLines(
  patchText: string,
  fallbackKind: NormalizedEditFile['changeKind'] = 'edited'
): { lines: NormalizedDiffLine[]; truncated: boolean } {
  const rawLines = patchText.split('\n')
  if (rawLines.at(-1) === '') rawLines.pop()

  const hasMarkers = rawLines.some(
    (l) => l.startsWith('@@') || l.startsWith('+') || l.startsWith('-')
  )
  if (!hasMarkers && (fallbackKind === 'added' || fallbackKind === 'deleted')) {
    return wholeFileDiffLines(
      patchText,
      fallbackKind === 'added' ? 'add' : 'del'
    )
  }

  const lines: NormalizedDiffLine[] = []
  let oldNo: number | null = null
  let newNo: number | null = null
  let sawHunk = false

  for (const raw of rawLines) {
    if (
      raw.startsWith('diff ') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('new file mode') ||
      raw.startsWith('deleted file mode') ||
      raw.startsWith('similarity index') ||
      raw.startsWith('rename ')
    ) {
      continue
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) {
      if (sawHunk && lines.length > 0) {
        lines.push({
          kind: 'gap',
          text: '',
          oldLineNumber: null,
          newLineNumber: null,
        })
      }
      sawHunk = true
      oldNo = Number.parseInt(hunk[1]!, 10)
      newNo = Number.parseInt(hunk[2]!, 10)
      continue
    }
    if (raw === '\\ No newline at end of file') continue
    if (raw.startsWith('+')) {
      lines.push({
        kind: 'add',
        text: raw.slice(1),
        oldLineNumber: null,
        newLineNumber: newNo,
      })
      if (newNo !== null) newNo += 1
    } else if (raw.startsWith('-')) {
      lines.push({
        kind: 'del',
        text: raw.slice(1),
        oldLineNumber: oldNo,
        newLineNumber: null,
      })
      if (oldNo !== null) oldNo += 1
    } else {
      lines.push({
        kind: 'context',
        text: raw.startsWith(' ') ? raw.slice(1) : raw,
        oldLineNumber: oldNo,
        newLineNumber: newNo,
      })
      if (oldNo !== null) oldNo += 1
      if (newNo !== null) newNo += 1
    }
    if (lines.length >= MAX_DIFF_LINES) {
      return { lines, truncated: true }
    }
  }

  return { lines, truncated: false }
}

function parseMultiFilePatch(
  patchText: string,
  fallbackPath = 'file'
): NormalizedEditFile[] {
  const files: NormalizedEditFile[] = []
  const sections = patchText.split(/(?=^diff --git )/m)
  for (const section of sections) {
    if (!section.trim()) continue
    const oldHeader = /^---\s+(?:a\/)?(.+)$/m.exec(section)?.[1]?.trim()
    const newHeader = /^\+\+\+\s+(?:b\/)?(.+)$/m.exec(section)?.[1]?.trim()
    const gitHeader = /^diff --git a\/(.+?) b\/(.+)$/m.exec(section)
    const oldClean =
      oldHeader === '/dev/null' ? null : (oldHeader ?? gitHeader?.[1] ?? null)
    const newClean =
      newHeader === '/dev/null' ? null : (newHeader ?? gitHeader?.[2] ?? null)
    const path = newClean ?? oldClean ?? fallbackPath
    const changeKind: NormalizedEditFile['changeKind'] =
      oldHeader === '/dev/null'
        ? 'added'
        : newHeader === '/dev/null'
          ? 'deleted'
          : oldClean && newClean && oldClean !== newClean
            ? 'renamed'
            : 'edited'
    const parsed = parseUnifiedPatchLines(section, changeKind)
    if (parsed.lines.length > 0) {
      files.push(
        finalizeEditFile({
          path,
          oldPath: changeKind === 'renamed' ? oldClean : null,
          changeKind,
          lines: parsed.lines,
          truncated: parsed.truncated,
        })
      )
    }
  }
  return files
}

function parseBeginPatchEnvelope(envelope: string): NormalizedEditFile[] {
  const files: NormalizedEditFile[] = []
  let current: {
    path: string
    oldPath: string | null
    changeKind: NormalizedEditFile['changeKind']
    lines: NormalizedDiffLine[]
    truncated: boolean
  } | null = null

  const flush = () => {
    if (current) {
      files.push(finalizeEditFile(current))
      current = null
    }
  }

  for (const raw of envelope.split('\n')) {
    if (raw.startsWith('*** Begin Patch') || raw.startsWith('*** End Patch')) {
      continue
    }
    if (raw.startsWith('*** Add File: ')) {
      flush()
      current = {
        path: raw.slice('*** Add File: '.length).trim(),
        oldPath: null,
        changeKind: 'added',
        lines: [],
        truncated: false,
      }
      continue
    }
    if (raw.startsWith('*** Delete File: ')) {
      flush()
      current = {
        path: raw.slice('*** Delete File: '.length).trim(),
        oldPath: null,
        changeKind: 'deleted',
        lines: [],
        truncated: false,
      }
      continue
    }
    if (raw.startsWith('*** Update File: ')) {
      flush()
      current = {
        path: raw.slice('*** Update File: '.length).trim(),
        oldPath: null,
        changeKind: 'edited',
        lines: [],
        truncated: false,
      }
      continue
    }
    if (raw.startsWith('*** Move to: ') && current) {
      current.oldPath = current.path
      current.path = raw.slice('*** Move to: '.length).trim()
      current.changeKind = 'renamed'
      continue
    }
    if (!current) continue
    if (raw.startsWith('@@')) {
      if (current.lines.length > 0 && current.lines.at(-1)?.kind !== 'gap') {
        current.lines.push({
          kind: 'gap',
          text: '',
          oldLineNumber: null,
          newLineNumber: null,
        })
      }
      continue
    }
    if (current.lines.length >= MAX_DIFF_LINES) {
      current.truncated = true
      continue
    }
    if (raw.startsWith('+')) {
      current.lines.push({
        kind: 'add',
        text: raw.slice(1),
        oldLineNumber: null,
        newLineNumber: null,
      })
    } else if (raw.startsWith('-')) {
      current.lines.push({
        kind: 'del',
        text: raw.slice(1),
        oldLineNumber: null,
        newLineNumber: null,
      })
    } else if (raw.startsWith(' ')) {
      current.lines.push({
        kind: 'context',
        text: raw.slice(1),
        oldLineNumber: null,
        newLineNumber: null,
      })
    }
  }
  flush()
  return files
}

function commandExecutionKind(
  item: Extract<AgentItem, { type: 'commandExecution' }>
): 'read' | 'search' | 'list' | 'explore' | 'command' {
  const types = uniqueStrings(item.actions.map((action) => action.type))
  if (types.length === 0 || types.includes('unknown')) return 'command'
  if (types.length > 1) return 'explore'
  const single = types[0] as 'read' | 'search' | 'listFiles'
  return ({ read: 'read', search: 'search', listFiles: 'list' } as const)[
    single
  ]
}

function extractQuestionSummary(args: Record<string, unknown>): string | undefined {
  if (typeof args.question === 'string' && args.question.trim()) {
    return firstLine(args.question)
  }
  if (Array.isArray(args.questions) && args.questions.length > 0) {
    const first = args.questions[0]
    if (isRecord(first)) {
      const q = stringArg(first, ['question', 'prompt', 'header'])
      if (q) {
        return args.questions.length > 1
          ? `${firstLine(q)} (+${args.questions.length - 1})`
          : firstLine(q)
      }
    }
  }
  return undefined
}

function extractUrlFromArgs(args: Record<string, unknown>): string | undefined {
  const direct = stringArg(args, ['url', 'href', 'uri'])
  if (direct) return direct
  if (Array.isArray(args.urls) && args.urls.length > 0) {
    const first = args.urls[0]
    if (typeof first === 'string' && first.trim()) return first.trim()
    if (isRecord(first)) return stringArg(first, ['url', 'href'])
  }
  return undefined
}

function stripProtocol(url: string): string {
  return url.replace(/^[a-z][a-z\d+.-]*:\/\//i, '')
}

function normalizeRecordArgs(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (isRecord(parsed)) return parsed
      } catch {
        // ignore malformed JSON
      }
    }
  }
  return {}
}

function primaryToolArg(args: Record<string, unknown>): string | undefined {
  const path = stringArg(args, ['file_path', 'filePath', 'path'])
  if (path) return basenameOf(path)
  return stringArg(args, [
    'query',
    'pattern',
    'command',
    'cmd',
    'url',
    'description',
    'name',
  ])
}

function basenameOf(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const parts = filePath.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) ?? filePath
}

function shortPath(value: string | undefined): string | undefined {
  if (!value) return undefined
  const parts = value.split(/[/\\]/).filter(Boolean)
  return parts.length <= 3 ? value : parts.slice(-3).join('/')
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? ''
}

function stringArg(
  args: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const val = args[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

function stringOrEmpty(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function uniqueStrings<T extends string>(values: readonly T[]): T[] {
  return [...new Set(values)].filter((v) => v !== '')
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 10) return `${seconds.toFixed(1).replace(/\.0$/, '')}s`
  const whole = Math.round(seconds)
  return whole >= 60 ? `${Math.floor(whole / 60)}m ${whole % 60}s` : `${whole}s`
}

export function formatTurnDuration(seconds: number): string {
  const totalSeconds = Number.isFinite(seconds)
    ? Math.max(0, Math.floor(seconds))
    : 0
  if (totalSeconds < 60) {
    return `${totalSeconds}s`
  }
  const minutes = Math.floor(totalSeconds / 60)
  const remainingSeconds = totalSeconds % 60
  if (minutes < 60) {
    return `${minutes}m ${remainingSeconds}s`
  }
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m ${remainingSeconds}s`
}

export type TurnWorkingStatusDescriptor = {
  active: boolean
  key: 'workingFor' | 'workedFor' | 'interruptedAfter' | 'failedAfter'
  label: string
  seconds: number
  liveActivityText: string | null
}

export function describeTurnWorkingStatus(
  input: {
    status: string
    startedAt?: string
    completedAt?: string
    durationMs?: number
    items: readonly AgentItem[]
  },
  nowMs: number
): TurnWorkingStatusDescriptor {
  const active = ['accepted', 'queued', 'inProgress'].includes(input.status)
  if (active) {
    const startedMs = input.startedAt ? Date.parse(input.startedAt) : NaN
    const seconds = Number.isFinite(startedMs)
      ? Math.max(0, Math.floor((nowMs - startedMs) / 1000))
      : 0
    let liveActivityText: string | null = null
    for (let i = input.items.length - 1; i >= 0; i--) {
      const candidate = input.items[i]!
      if (isActivityItem(candidate) && isActiveItem(candidate)) {
        const desc = describeActivityItem(candidate)
        liveActivityText = [desc.verb, desc.target].filter(Boolean).join(' ')
        break
      }
      if (candidate.type === 'reasoning' && isActiveItem(candidate)) {
        liveActivityText = extractReasoningHeader(candidate) ?? 'Thinking'
        break
      }
    }
    return {
      active: true,
      key: 'workingFor',
      label: `Working for ${formatTurnDuration(seconds)}`,
      seconds,
      liveActivityText,
    }
  }

  const rawMs =
    input.durationMs ??
    (input.startedAt && input.completedAt
      ? Date.parse(input.completedAt) - Date.parse(input.startedAt)
      : null)
  const seconds =
    rawMs !== null && Number.isFinite(rawMs) && rawMs > 0
      ? Math.max(1, Math.round(rawMs / 1000))
      : 0
  const dur = formatTurnDuration(seconds)

  if (input.status === 'interrupted' || input.status === 'cancelled') {
    return {
      active: false,
      key: 'interruptedAfter',
      label: `Interrupted after ${dur}`,
      seconds,
      liveActivityText: null,
    }
  }
  if (input.status === 'failed') {
    return {
      active: false,
      key: 'failedAfter',
      label: `Failed after ${dur}`,
      seconds,
      liveActivityText: null,
    }
  }
  return {
    active: false,
    key: 'workedFor',
    label: `Worked for ${dur}`,
    seconds,
    liveActivityText: null,
  }
}

/**
 * The latest bold header (`**Inspecting repository**`) of a reasoning summary.
 * Undefined when no part has one or the latest header is still streaming.
 */
export function extractReasoningHeader(
  item: Pick<Extract<AgentItem, { type: 'reasoning' }>, 'summary'>
): string | undefined {
  for (let i = item.summary.length - 1; i >= 0; i--) {
    const head = (item.summary[i] ?? '').trim().split('\n', 1)[0]!.trim()
    if (!head.startsWith('**')) continue
    const match = /^\*\*(.+?)\*\*$/u.exec(head)
    return match ? match[1]!.trim() || undefined : undefined
  }
  return undefined
}

export type TurnRenderSegment =
  | { kind: 'activity'; items: ActivityItem[]; intent?: string }
  | { kind: 'item'; item: Exclude<AgentItem, ActivityItem> }

export function groupTurnSegments(items: readonly AgentItem[]): TurnRenderSegment[] {
  const segments: TurnRenderSegment[] = []
  // A reasoning header waiting to title the next activity run.
  let pendingHeader: string | undefined
  // Whether the current activity run is titled by a reasoning header.
  let currentHasHeader = false
  // activeForm of the in-progress task in the latest task list seen so far.
  let latestActiveForm: string | undefined
  for (const item of items) {
    // Hook-injected prompt text is harness plumbing, not conversation content.
    if (item.type === 'hookPrompt') continue
    if (isActivityItem(item)) {
      const taskList =
        item.type === 'toolCall' ? extractNormalizedTaskList(item) : null
      if (taskList) {
        latestActiveForm = taskList.tasks.find(
          (task) => task.status === 'in_progress'
        )?.activeForm
      }
      let segment = segments.at(-1)
      if (segment?.kind !== 'activity' || pendingHeader !== undefined) {
        segment = { kind: 'activity', items: [] }
        currentHasHeader = pendingHeader !== undefined
        if (pendingHeader !== undefined) segment.intent = pendingHeader
        pendingHeader = undefined
        segments.push(segment)
      }
      segment.items.push(item)
      if (!currentHasHeader) {
        if (latestActiveForm) segment.intent = latestActiveForm
        else delete segment.intent
      }
    } else if (item.type === 'reasoning') {
      // Like the Codex desktop app, reasoning text never reaches the
      // transcript; only its short bold header may title the next activity
      // run, and a live "Thinking" line shows while it runs.
      const header = extractReasoningHeader(item)
      if (header) pendingHeader = header
      if (isActiveItem(item)) segments.push({ kind: 'item', item })
    } else if (item.type !== 'agentMessage' || item.text.trim()) {
      segments.push({ kind: 'item', item })
    }
  }
  return segments
}

export type TurnFoldLayout = {
  userSegments: TurnRenderSegment[]
  /** Segments hidden inside `Worked for ...` until the user expands the turn. */
  foldedSegments: TurnRenderSegment[]
  /** Segments that remain visible after settlement (final summary, plans, worker spawns). */
  visibleAfterFoldSegments: TurnRenderSegment[]
  /** All non-user segments in chronological order (used while running or when expanded). */
  chronologicalWorkAndAnswer: TurnRenderSegment[]
  canFold: boolean
}

/**
 * Orca-aligned settled-turn folding (`nativeChatTurnFold`):
 * - Running turns never fold (`canFold: false`); every thought, commentary, and tool call streams live.
 * - Once settled, the last non-empty `agentMessage` is anchored as the final answer (`visibleAfterFoldSegments`),
 *   and so is the last one before each steer (a later `userMessage`), which stays in place.
 *   alongside durable `plan` cards and `collaboration` spawns.
 * - All earlier intermediate `agentMessage` commentary and `activity` tool runs
 *   (settled `reasoning` is already dropped by `groupTurnSegments`)
 *   fold cleanly behind the `Worked for Xm Ys >` toggle bar.
 * - Failed turns with no final answer and no turn-level error card keep failed tool segments visible.
 */
export function buildTurnFoldLayout(
  items: readonly AgentItem[],
  options: { status: string; hasTurnError: boolean }
): TurnFoldLayout {
  const all = groupTurnSegments(items)
  const userSegments: TurnRenderSegment[] = []
  const chronologicalWorkAndAnswer: TurnRenderSegment[] = []

  // Only the turn's opening prompt sits above the work. Later user messages are
  // steers folded into the running turn; they stay in chronological order.
  for (const seg of all) {
    if (
      userSegments.length === 0 &&
      seg.kind === 'item' &&
      seg.item.type === 'userMessage'
    ) {
      userSegments.push(seg)
    } else {
      chronologicalWorkAndAnswer.push(seg)
    }
  }

  const running = ['accepted', 'queued', 'inProgress'].includes(options.status)
  if (running) {
    return {
      userSegments,
      foldedSegments: [],
      visibleAfterFoldSegments: chronologicalWorkAndAnswer,
      chronologicalWorkAndAnswer,
      canFold: false,
    }
  }

  // The last assistant prose before each steer and at the end of the turn is
  // an answer the user saw; keep each one visible alongside the steers.
  const answerIndices = new Set<number>()
  let answerIndex = -1
  let lastProseIndex = -1
  for (let i = 0; i < chronologicalWorkAndAnswer.length; i++) {
    const seg = chronologicalWorkAndAnswer[i]!
    if (seg.kind !== 'item') continue
    if (seg.item.type === 'userMessage') {
      if (lastProseIndex !== -1) answerIndices.add(lastProseIndex)
      lastProseIndex = -1
    } else if (
      seg.item.type === 'agentMessage' &&
      seg.item.text.trim().length > 0
    ) {
      lastProseIndex = i
      answerIndex = i
    }
  }
  if (lastProseIndex !== -1) answerIndices.add(lastProseIndex)

  const keepFailedActivityVisible =
    options.status === 'failed' && answerIndex === -1 && !options.hasTurnError

  const foldedSegments: TurnRenderSegment[] = []
  const visibleAfterFoldSegments: TurnRenderSegment[] = []

  for (let i = 0; i < chronologicalWorkAndAnswer.length; i++) {
    const seg = chronologicalWorkAndAnswer[i]!
    const isFinalAnswer = answerIndices.has(i)
    const isSteer = seg.kind === 'item' && seg.item.type === 'userMessage'
    const isPlan = seg.kind === 'item' && seg.item.type === 'plan'
    const hasCollaboration =
      seg.kind === 'activity' &&
      seg.items.some((act) => act.type === 'collaboration')
    const hasUnhandledFailure =
      keepFailedActivityVisible &&
      seg.kind === 'activity' &&
      seg.items.some(isFailedItem)

    if (isFinalAnswer || isSteer || isPlan || hasCollaboration || hasUnhandledFailure) {
      visibleAfterFoldSegments.push(seg)
    } else {
      foldedSegments.push(seg)
    }
  }

  return {
    userSegments,
    foldedSegments,
    visibleAfterFoldSegments,
    chronologicalWorkAndAnswer,
    canFold: foldedSegments.length > 0,
  }
}

// ---- Turn outcome presentation ----

const INTERRUPTED_TURN_STATUSES = new Set(['interrupted', 'cancelled'])

/** True when the turn was stopped (by the user or a restart) rather than failed. */
export function isInterruptedTurnStatus(status: string): boolean {
  return INTERRUPTED_TURN_STATUSES.has(status)
}

/**
 * A stopped turn with no items and no error has nothing to show. These come
 * from native turns the driver could not attach to a conversation turn (for
 * example a Codex review turn that started before its binding was known) and
 * later swept to `interrupted` on app start; rendering them only adds a
 * confusing "Interrupted after 0s" row.
 */
export function isEmptyStoppedTurn(
  turn: Pick<AgentTurn, 'status' | 'items' | 'error'>
): boolean {
  return (
    isInterruptedTurnStatus(turn.status) &&
    turn.items.length === 0 &&
    !turn.error
  )
}

// Codex appends this canned message whenever a review ends without output,
// including when the reviewer failed outright. Next to a real error card it
// misleadingly suggests the user interrupted the review.
const CODEX_REVIEW_ABORT_NOTICE = /^Review was interrupted\. Please re-run \/review/

export function isCodexReviewAbortNotice(item: AgentItem): boolean {
  return (
    item.type === 'agentMessage' &&
    CODEX_REVIEW_ABORT_NOTICE.test(item.text.trim())
  )
}

/** Items to render for a settled turn, dropping notices the turn outcome already explains. */
// OpenAI models write web-search citations inline as private-use markers:
// U+E200 "cite" U+E202 "turn0search1" ... U+E201. Codex's agentMessage item
// carries no URL for them, so they are removed whole (also an unfinished one
// at the end of a streaming message, and stray delimiters).
const CITATION_MARKER = /[ \t]*\uE200[^\uE200\uE201]*\uE201/g
// An unclosed marker (malformed, or still streaming) ends where its ids end.
const UNCLOSED_CITATION_MARKER = /[ \t]*\uE200[\w\uE202-]*/g
const CITATION_DELIMITER = /[\uE200-\uE202]/g

export function stripCitationMarkers(text: string): string {
  if (!/[\uE200-\uE202]/.test(text)) return text
  return text
    .replace(CITATION_MARKER, '')
    .replace(UNCLOSED_CITATION_MARKER, '')
    .replace(CITATION_DELIMITER, '')
}

/** The item with citation markers removed from assistant text; the same object when there are none. */
export function withoutCitationMarkers(item: AgentItem): AgentItem {
  if (item.type !== 'agentMessage') return item
  const text = stripCitationMarkers(item.text)
  return text === item.text ? item : { ...item, text }
}

export function visibleTurnItems(
  turn: Pick<AgentTurn, 'status' | 'items' | 'error'>
): AgentItem[] {
  if (!turn.error && turn.status !== 'failed') return [...turn.items]
  return turn.items.filter((item) => !isCodexReviewAbortNotice(item))
}

export type TurnErrorPresentation = {
  title: string
  message: string
  hint: string | null
  code: string
}

function parseProviderErrorPayload(
  message: string
): { message?: string; code?: string } | null {
  const start = message.indexOf('{')
  if (start === -1) return null
  try {
    const parsed = JSON.parse(message.slice(start)) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    const inner =
      record.error && typeof record.error === 'object'
        ? (record.error as Record<string, unknown>)
        : record
    return {
      message: typeof inner.message === 'string' ? inner.message : undefined,
      code: typeof inner.code === 'string' ? inner.code : undefined,
    }
  } catch {
    return null
  }
}

/** Turns a raw provider error (often a JSON blob) into one readable error card. */
export function describeTurnError(error: {
  message: string
  code: string
}): TurnErrorPresentation {
  const payload = parseProviderErrorPayload(error.message)
  const message = payload?.message?.trim() || error.message
  const providerCode = payload?.code ?? null
  if (providerCode === 'model_not_found') {
    return {
      title: 'Model not available for this account',
      message,
      hint: 'Choose a different model in the composer, or change `model` in your Codex config.toml, then retry.',
      code: providerCode,
    }
  }
  return {
    title: 'Turn failed',
    message,
    hint: null,
    code: providerCode ?? error.code,
  }
}
