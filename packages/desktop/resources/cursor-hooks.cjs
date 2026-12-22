'use strict'

// Runs in Cursor's hook process. Keep reports and per-session type snapshots out of the workspace.
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { createRequire } = require('node:module')
const { execFileSync } = require('node:child_process')

const state = path.join(__dirname, 'state')
delete process.env.ELECTRON_RUN_AS_NODE
process.env.AGENTIC_NODE_DIR = state

const fastBin = path.resolve(__dirname, '../bin')

function fastContext(event) {
  const cwd = event.workspace_roots?.[0] || event.cwd
  if (!cwd || !fs.existsSync(path.join(cwd, 'data'))) return
  const start = event.hook_event_name === 'sessionStart'
  if (!start && !fs.existsSync(path.join(cwd, 'output'))) return
  return JSON.parse(execFileSync(path.join(fastBin, 'agentic-fast-hook'),
    start ? ['start'] : ['review', path.join(cwd, 'data'), path.join(cwd, 'output')], {
      cwd, input: JSON.stringify(event), encoding: 'utf8',
      env: { ...process.env, PATH: fastBin + path.delimiter + process.env.PATH },
    }))
}

function beforeShell(event) {
  const result = require('./cursor-hook.cjs').hook(event)
  if (/(?:^|[\s;&|])agentic-(?:fast|preview)(?=\s|$)/.test(event.tool_input?.command)) {
    const bin = fastBin.replaceAll("'", "'\\''")
    return { updated_input: { ...event.tool_input, command: `export PATH='${bin}':"$PATH"; ${event.tool_input.command}` } }
  }
  const input = result.updated_input
  if (input?.command.includes('agentic-node cursor-output')) {
    const bin = path.join(__dirname, 'bin').replaceAll("'", "'\\''")
    input.command = `export PATH='${bin}':"$PATH"; ${input.command}`
  }
  // Keep Agentic Node's summaries and explicit raw-output choices intact.
  const rtk = process.argv[2]
  if (input || !rtk || event.tool_name !== 'Shell') return result
  const reply = JSON.parse(execFileSync(rtk, ['hook', 'cursor'], {
    input: JSON.stringify(event), encoding: 'utf8', cwd: event.cwd || event.workspace_roots?.[0],
  }))
  if (!reply.updated_input) return reply
  reply.updated_input = { ...event.tool_input, ...reply.updated_input }
  if (process.platform !== 'win32') {
    // Cursor's login shell can replace the PATH inherited from Noop.
    const dir = path.dirname(rtk).replaceAll("'", "'\\''")
    reply.updated_input.command = `export PATH='${dir}':"$PATH"; ${reply.updated_input.command}`
  }
  return reply
}

// Capture only the final display, never the bytes feeding a pipe or a file.
// Keep the original shell syntax (including here-documents) and run it once.
function shellHook(event) {
  const dir = process.env.NOOP_HEADROOM_DIR
  // A request for original bytes must also bypass RTK and Node summaries.
  if (dir && event.tool_input?.command?.includes('$NOOP_HEADROOM_DIR/')) return {}
  const reply = beforeShell(event)
  const input = { ...event.tool_input, ...reply.updated_input }
  const command = input.command
  if (!dir || event.tool_name !== 'Shell' || !command || reply.permission === 'deny' ||
      command.includes(dir) || command.includes('NOOP_HEADROOM_DIR') ||
      process.env.AGENTIC_NODE_OUT === 'raw' || command.includes('AGENTIC_NODE_OUT=raw')) return reply
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  const raw = path.join(dir, randomUUID())
  // The SDK uses the original command to distinguish file reads from logs.
  fs.writeFileSync(raw + '.json', JSON.stringify({ command: event.tool_input.command }), { mode: 0o600 })
  const file = quote(raw)
  const filter = [process.env.NOOP_HEADROOM_PYTHON, '-I', path.join(__dirname, 'cursor-headroom.py'),
    process.env.NOOP_HEADROOM_PROFILE].map(quote).join(' ')
  // Preserve shell state (e.g. cd). Isolate explicit exits so the filter runs.
  const group = /\b(exit|exec|return)\b/.test(command) ? `(\n${command}\n)` : `{\n${command}\n}`
  input.command = `${group} >${file}\n${filter} "$?" ${file}`
  return { ...reply, updated_input: input }
}

// Agentic TS feedback uses the edited project's compiler and nearest tsconfig.
function afterEdit(event) {
  if (!['Write', 'Edit', 'StrReplace'].includes(event.tool_name)) return
  const target = event.tool_input?.file_path
  if (!target || !/\.[cm]?tsx?$/.test(target)) return
  // Plugin hooks can run in the plugin directory, outside the project.
  const roots = event.workspace_roots?.length ? event.workspace_roots : [event.cwd ?? process.cwd()]
  const candidate = path.resolve(roots[0], target)
  if (!fs.existsSync(candidate)) return
  const file = fs.realpathSync(candidate)
  const workspace = roots.map(root => fs.realpathSync(root)).find(root => file.startsWith(root + path.sep))
  if (!workspace) return
  const ts = createRequire(file)('typescript')
  const config = ts.findConfigFile(path.dirname(file), ts.sys.fileExists)
  if (!config) return
  const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} })
  if (!parsed) return
  // Check the edit, its imports and ambient declarations within Cursor's hook timeout.
  const program = ts.createProgram({
    rootNames: [file, ...parsed.fileNames.filter(name => /\.d\.[cm]?ts$/.test(name))],
    options: parsed.options,
    projectReferences: parsed.projectReferences,
  })
  const source = program.getSourceFile(file)
  if (!source) return
  const issues = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
    .filter(d => d.category === ts.DiagnosticCategory.Error)
    .map(d => {
      const { line, character } = source.getLineAndCharacterOfPosition(d.start ?? 0)
      return { message: `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`, at: `${line + 1}:${character + 1}` }
    })
  const types = Object.create(null)
  const checker = program.getTypeChecker()
  for (const statement of source.statements) {
    const declarations = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement]
    for (const { name } of declarations) {
      if (name && ts.isIdentifier(name)) types[name.text] = checker.typeToString(checker.getTypeAtLocation(name), name)
    }
  }

  let previous = { errors: [], types: {} }
  if (event.session_id) {
    const key = createHash('sha256').update(JSON.stringify([event.session_id, file])).digest('hex')
    fs.mkdirSync(state, { recursive: true, mode: 0o700 })
    const snapshot = path.join(state, key + '.json')
    if (fs.existsSync(snapshot)) previous = JSON.parse(fs.readFileSync(snapshot, 'utf8'))
    fs.writeFileSync(snapshot, JSON.stringify({ errors: issues.map(d => d.message), types }), { mode: 0o600 })
  }
  // Match by message, so line shifts alone do not report errors again.
  const fresh = new Map()
  let added = 0
  for (const { message, at } of issues) {
    const index = previous.errors.indexOf(message)
    if (index >= 0) previous.errors.splice(index, 1)
    else {
      if (!fresh.has(message)) fresh.set(message, [])
      fresh.get(message).push(at)
      added++
    }
  }
  const lines = []
  if (added || previous.errors.length) {
    lines.push(`New: ${added}  Remaining: ${issues.length - added}  Resolved: ${previous.errors.length}`)
    for (const [message, locations] of fresh) lines.push(`${locations.join(', ')} ${message}`)
  }
  for (const [name, type] of Object.entries(types)) {
    if (Object.hasOwn(previous.types, name) && previous.types[name] !== type) {
      lines.push(`${name}: ${previous.types[name]} → ${type}`)
    }
  }
  if (lines.length) return { additional_context: ['[agentic-ts] ' + path.relative(workspace, file), ...lines].join('\n') }
}

if (process.argv[2] === 'cursor-output') {
  require('./cursor-hook.cjs').run(process.argv.slice(3))
} else {
  const event = JSON.parse(fs.readFileSync(0, 'utf8'))
  let reply
  if (event.hook_event_name === 'preToolUse') reply = shellHook(event)
  if (process.argv[2] === 'fast') {
    reply = fastContext(event)
  } else if (event.hook_event_name === 'postToolUse') {
    try {
      reply = afterEdit(event)
    } catch (error) {
      // Editing must remain possible in a project without a working compiler.
      if (error.code !== 'MODULE_NOT_FOUND') console.error('Type feedback skipped:', error.message)
    }
  }
  // A project's stdout preload can truncate a long JSON line and invalidate the hook response.
  fs.writeFileSync(1, JSON.stringify(reply ?? {}) + '\n')
}
