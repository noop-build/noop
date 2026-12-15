import { forEachChild, parse, type SyntaxNode } from 'unbash'

const nodeRunners = new Set(['node', 'nodejs', 'tsx', 'ts-node', 'ts-node-esm'])

function commandLabel(name: string, args: readonly string[]): string {
  const executable = name.split('/').at(-1) || name
  if (!/^[\w.@+-]+$/.test(executable)) return 'Dynamic command'
  if (nodeRunners.has(executable)) return 'node'
  if (/^(?:pythonw?|pypy)(?:\d+(?:\.\d+)*)?$/.test(executable)) return 'python'

  // Only use literal command / script names as labels, never paths or inline code.
  const [verb, script] = args
  const literal = (value?: string) => value && /^[a-zA-Z0-9_@][\w:@./-]*$/.test(value)
  if (executable === 'npm' || executable === 'pnpm' || executable === 'yarn') {
    if ((verb === 'run' || verb === 'run-script') && literal(script)) {
      if (executable === 'npm' && script === 'test') return 'npm test'
      return `${executable} run ${script}`
    }
    if (executable === 'npm' && (verb === 't' || verb === 'tst')) return 'npm test'
    if (verb === 'exec' && nodeRunners.has(script)) return 'node'
    return literal(verb) ? `${executable} ${verb}` : executable
  }
  if (executable === 'npx') {
    const runner = args.find(arg => !['--yes', '-y', '--no-install', '--'].includes(arg))
    if (runner && nodeRunners.has(runner.split('@')[0])) return 'node'
    return literal(runner) ? `npx ${runner}` : 'npx'
  }
  if (executable === 'git' && literal(verb)) return `git ${verb}`
  return executable
}

export function shellCommandGroups(source: string): string[] {
  const script = parse(source)
  if (script.errors?.length) return ['Unparsed shell command']
  const labels = new Set<string>()
  function visit(node: SyntaxNode): void {
    if (node.type === 'Command') {
      if (node.name) {
        labels.add(commandLabel(node.name.value, node.args.map(arg => arg.type === 'Word' ? arg.value : '')))
      }
      return
    }
    // Annotate the submitted command, without inspecting inline scripts or heredoc bodies.
    if (node.type === 'Word' || node.type === 'Function') return
    forEachChild(node, visit)
  }
  visit(script)
  if (labels.size > 1) labels.delete('cd')
  return labels.size ? [...labels].sort() : ['Shell expression']
}

const cursorOperations: Record<string, string> = {
  globToolCall: 'Find files (glob)',
  grepToolCall: 'Search file contents',
  editToolCall: 'Edit files',
  readToolCall: 'Read files',
  updateTodosToolCall: 'Update tasks',
  getMcpToolsToolCall: 'List MCP tools',
}

export function toolOperation(name: string): string {
  return Object.hasOwn(cursorOperations, name) ? cursorOperations[name] : name
}
