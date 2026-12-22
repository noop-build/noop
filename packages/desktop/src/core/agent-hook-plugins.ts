import { chmod, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { supportsAgentHook, type AgentHook } from '../shared/agent-hooks'
import { copyFastSkill, shellQuote as quote } from './agentic-fast'
import { writeCursorHookPlugin } from './ai-memory/hooks'
import { writeFileAtomic } from './bots/fs-utils'

type Command = { type: 'command'; command: string; matcher?: string; timeout?: number; loop_limit?: number }

/** Cursor login shells can reset PATH. Keep the hook and its output wrapper in the same plugin. */
async function cursorCommands(dir: string, rtk?: string): Promise<Record<string, Command[]>> {
  const source = path.join(path.dirname(require.resolve('agentic-node/package.json')), 'src')
  for (const file of ['cursor-hook.cjs', 'check-summary.cjs', 'config.cjs', 'stack.cjs']) {
    await writeFileAtomic(path.join(dir, file), await readFile(path.join(source, file), 'utf8'))
  }
  const runner = path.join(dir, 'cursor-hooks.cjs')
  await writeFileAtomic(runner, await readFile(path.resolve(__dirname, '../../resources/cursor-hooks.cjs'), 'utf8'))
  const bin = path.join(dir, 'bin', 'agentic-node')
  const command = `env ELECTRON_RUN_AS_NODE=1 ${quote(process.execPath)} ${quote(runner)}`
  await writeFileAtomic(bin, `#!/bin/sh\nexec ${command} "$@"\n`)
  await chmod(bin, 0o700)
  await copyFastSkill(path.join(dir, 'skills'))
  const fastBin = path.resolve(dir, '../bin')
  const fast = `env PATH=${quote(fastBin)}:"$PATH" ${quote(path.join(fastBin, 'agentic-fast-hook'))}`
  return {
    sessionStart: [{ type: 'command', command: `${command} fast` }],
    preToolUse: [{ type: 'command', command: rtk ? `${command} ${quote(rtk)}` : command, matcher: 'Shell' }],
    postToolUse: [
      { type: 'command', command, matcher: '^(Write|Edit|StrReplace)$', timeout: 15 },
      { type: 'command', command: fast, matcher: '^(Read|Grep)$' },
      { type: 'command', command: `${command} fast`, matcher: '^(Shell|Write|Edit|StrReplace)$', timeout: 15 },
    ],
    stop: [{ type: 'command', command: `${command} fast`, timeout: 15, loop_limit: 2 }],
  }
}

/** Cursor always gets the built-in hooks. Other plugins are only needed for RTK or user commands. */
export async function writeAgentHookPlugins(root: string, agents: Set<string>, hooks: readonly AgentHook[], rtk?: string) {
  const plugins: Partial<Record<'cursor' | 'copilot' | 'pi' | 'opencode', string>> = {}
  for (const agent of ['cursor', 'copilot', 'pi', 'opencode'] as const) {
    if (!agents.has(agent)) continue
    const commands = hooks.filter(({ event }) => supportsAgentHook(agent, event))
    if (!rtk && !commands.length && agent !== 'cursor') continue
    const dir = path.join(root, agent)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if (agent === 'cursor' || agent === 'copilot') {
      // Copilot's PascalCase names select its Claude-compatible input fields.
      const entries: Record<string, Command[]> = agent === 'cursor' ? await cursorCommands(dir, rtk) : {}
      for (const { event, command } of commands) {
        const key = agent === 'copilot' ? event
          : event === 'UserPromptSubmit' ? 'beforeSubmitPrompt' : event[0].toLowerCase() + event.slice(1)
        const handlers = entries[key] ??= []
        handlers.push({ type: 'command', command })
      }
      if (rtk && agent === 'copilot') {
        const handlers = entries.PreToolUse ??= []
        handlers.push({ type: 'command', matcher: 'Bash', command: 'rtk hook copilot' })
      }
      const config = { version: 1, hooks: entries }
      if (agent === 'cursor') {
        await writeCursorHookPlugin(dir, 'noop-hooks', config)
      } else {
        const manifest = { name: 'noop-hooks', version: '1.0.0', hooks: 'hooks.json' }
        await writeFileAtomic(path.join(dir, 'plugin.json'), JSON.stringify(manifest))
        await writeFileAtomic(path.join(dir, 'hooks.json'), JSON.stringify(config))
      }
      plugins[agent] = dir
    } else {
      const file = path.join(dir, 'noop-hooks.mjs')
      const config = `const hooks = ${JSON.stringify(commands)}\nconst rtk = ${JSON.stringify(rtk ?? null)}\n`
      await writeFileAtomic(file, config + COMMAND + (agent === 'pi' ? PI : OPENCODE))
      plugins[agent] = file
    }
  }
  return plugins
}

// Pi and OpenCode expose callbacks instead of command hooks. The callbacks
// run in the harness. Only the saved command goes to the shell, event data goes to stdin.
const COMMAND = `
import { exec } from 'node:child_process'

async function run(event, cwd, fields) {
  for (const hook of hooks) {
    if (hook.event !== event) continue
    const denied = await new Promise((resolve, reject) => {
      const child = exec(hook.command, { cwd, timeout: 30000 }, (error, stdout, stderr) => {
        if (event === 'PreToolUse' && error?.code === 2) return resolve(stderr.trim() || 'Blocked by hook')
        if (error) return reject(error)
        resolve()
      })
      // A command can exit successfully without reading stdin.
      child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') reject(error) })
      child.stdin.end(JSON.stringify({ hook_event_name: event, cwd, ...fields }) + '\\n')
    })
    if (denied) return denied
  }
}
`

const PI = `
export default function (pi) {
  const events = {
    SessionStart: 'session_start', UserPromptSubmit: 'before_agent_start',
    PreToolUse: 'tool_call', PostToolUse: 'tool_result', PreCompact: 'session_before_compact',
    Stop: 'agent_end', SessionEnd: 'session_shutdown',
  }
  const names = new Set(hooks.map(hook => hook.event))
  if (rtk) names.add('PreToolUse')
  for (const name of names) {
    pi.on(events[name], async (event, ctx) => {
      const reason = await run(name, ctx.cwd, {
        session_id: ctx.sessionManager.getSessionId(), prompt: event.prompt,
        tool_name: event.toolName, tool_input: event.input, tool_use_id: event.toolCallId,
        tool_response: event.content,
      })
      if (reason) return { block: true, reason }
      if (rtk && name === 'PreToolUse' && event.toolName === 'bash') {
        const { code, stdout } = await pi.exec(rtk, ['rewrite', '--', event.input.command], { cwd: ctx.cwd })
        // RTK exit 3 also carries a rewrite, with approval left to the host.
        if ((code === 0 || code === 3) && stdout) event.input.command = stdout.trimEnd()
      }
    })
  }
}
`

const OPENCODE = `
import { execFileSync } from 'node:child_process'

export default async ({ directory }) => ({
  event: async ({ event }) => {
    if (event.type === 'session.created') {
      await run('SessionStart', directory, { session_id: event.properties.info.id })
    } else if (event.type === 'session.idle') {
      await run('Stop', directory, { session_id: event.properties.sessionID })
    }
  },
  'chat.message': async (input, output) => {
    const prompt = output.parts.filter(part => part.type === 'text').map(part => part.text).join('\\n')
    await run('UserPromptSubmit', directory, { session_id: input.sessionID, prompt })
  },
  'tool.execute.before': async (input, output) => {
    const reason = await run('PreToolUse', directory, {
      session_id: input.sessionID, tool_name: input.tool, tool_input: output.args, tool_use_id: input.callID,
    })
    if (reason) throw new Error(reason)
    if (rtk && input.tool === 'bash') {
      const args = ['hook', 'opencode', '--', output.args.command]
      const reply = JSON.parse(execFileSync(rtk, args, { cwd: directory, encoding: 'utf8' }))
      if (reply.command) output.args.command = reply.command
    }
  },
  'tool.execute.after': async (input, output) => {
    await run('PostToolUse', directory, {
      session_id: input.sessionID, tool_name: input.tool, tool_input: input.args,
      tool_use_id: input.callID, tool_response: output.output,
    })
  },
  'experimental.session.compacting': async (input) => {
    await run('PreCompact', directory, { session_id: input.sessionID })
  },
})
`
