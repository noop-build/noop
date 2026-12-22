import { startLocalRuntimeHost } from './src/index.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const home = os.homedir()
const desktopRoot = path.resolve(import.meta.dirname, '../../apps/desktop')
const binary = execFileSync('which', ['codex'], { encoding: 'utf8' }).trim()
const binarySha256 = createHash('sha256')
  .update(await readFile(binary))
  .digest('hex')
const accountHome = path.join(home, '.noop/runtime/local-desktop/drivers/codex/acct-cc3dec0c-2558-4081-886f-78ebe054b002/home')
const stateDirectory = path.join(home, '.noop/runtime/local-desktop/state')
const projectId = 'swebench-django-10914'
const workspaceRoot = path.join(home, '.noop/workspaces/swebench-django-10914')
const modelRef = 'codex/openai/gpt-5.6-terra'
const reasoningEffort = 'medium'
const runId = 'verify-real-pipeline-' + Date.now()

const problemStatement = `Set default FILE_UPLOAD_PERMISSION to 0o644.

Description:

Hello,
As far as I can see, the File Uploads documentation page does not mention any permission issues.
What I would like to see is a warning that in absence of explicitly configured FILE_UPLOAD_PERMISSIONS, the permissions for a file uploaded to FileSystemStorage might not be consistent depending on whether a MemoryUploadedFile or a TemporaryUploadedFile was used for temporary storage of the uploaded data (which, with the default FILE_UPLOAD_HANDLERS, in turn depends on the uploaded data size).
The tempfile.NamedTemporaryFile + os.rename sequence causes the resulting file permissions to be 0o0600 on some systems (I experience it here on CentOS 7.4.1708 and Python 3.6.5). In all probability, the implementation of Python's built-in tempfile module explicitly sets such permissions for temporary files due to security considerations.
I found mentions of this issue on GitHub, but did not manage to find any existing bug report in Django's bug tracker.`

const scope = 'This is a real checkout of the django/django repository at the exact pre-fix commit. Fix the bug described above with the minimal, correct change to the existing source (this is the well-known Django fix: change the default FILE_UPLOAD_PERMISSIONS setting in django/conf/global_settings.py from None to 0o644). Only edit source files already in this repository. Do not run pip install, do not create new files unless necessary, do not touch git history.'

const prompt = `${problemStatement}\n\n${scope}`

console.log(`[${runId}] starting local runtime host (real pipeline: app-server -> orchestration-worker -> codex-agent-driver -> codex app-server)`)
const host = await startLocalRuntimeHost({
  driver: { driverId: 'codex', binary, binarySha256, home: accountHome },
  runtimeGeneration: 1787317172798,
  stateDirectory,
  queueCapacity: 64,
  heartbeatIntervalMs: 1000,
  shutdownTimeoutMs: 30000,
  projects: [{ projectId, workspaceRoot }],
})

const client = host.createInProcessClient(runId)
let requestId = 0
async function rpc(method, params) {
  const response = await client.request({ jsonrpc: '2.0', id: ++requestId, method, params })
  console.log(`[${runId}] ${method} ->`, response.error ? `ERROR ${JSON.stringify(response.error)}` : 'ok')
  if (response.error) throw new Error(`${method}: ${JSON.stringify(response.error)}`)
  return response.result
}

let terminal
let threadId, turnId
try {
  await rpc('initialize', { protocolVersion: '1', clientInfo: { name: 'noop-desktop-manual-verify', version: '1' } })
  await client.notify({ jsonrpc: '2.0', method: 'initialized', params: {} })

  ;({ threadId } = await rpc('thread/start', {
    projectId,
    modelRef,
    idempotencyKey: `${runId}-thread`,
  }))
  console.log(`[${runId}] threadId=${threadId}`)

  ;({ turnId } = await rpc('turn/start', {
    threadId,
    idempotencyKey: `${runId}-turn`,
    input: { schemaVersion: '1', parts: [{ type: 'text', text: prompt }] },
    options: { modelRef, reasoningEffort },
  }))
  console.log(`[${runId}] turnId=${turnId}`)

  const turnStarted = Date.now()
  let cursor
  const events = []
  while (!terminal) {
    if (Date.now() - turnStarted > 5 * 60_000) throw new Error('turn exceeded 5 minutes')
    const batch = await rpc('events/read', { threadId, cursor })
    cursor = batch.cursor
    for (const envelope of batch.events) {
      events.push(envelope)
      const event = envelope.event
      if (event.type === 'approval.changed' && event.approval.status === 'pending') {
        const choice = event.approval.choices.find((c) => c.choiceId === 'allow-session') ?? event.approval.choices.find((c) => c.choiceId === 'allow-once')
        console.log(`[${runId}] approval pending -> responding ${choice.choiceId}`)
        await rpc('approval/respond', {
          threadId,
          approvalId: event.approval.approvalId,
          choiceId: choice.choiceId,
          idempotencyKey: `${runId}-approval-${event.approval.approvalId}`,
        })
      }
      if (event.type === 'userInput.changed' && event.request.status === 'pending') {
        throw new Error('user input required')
      }
      if (
        event.type === 'turn.changed' &&
        event.turn.turnId === turnId &&
        ['completed', 'interrupted', 'failed', 'cancelled'].includes(event.turn.status)
      ) {
        terminal = event.turn
      }
    }
    if (!terminal) await delay(500)
  }
  console.log(`[${runId}] terminal turn status:`, terminal.status)
  await writeFile('/tmp/verify-run-events.json', JSON.stringify(events, null, 2))
  const thread = await rpc('thread/read', { threadId })
  await writeFile('/tmp/verify-run-thread.json', JSON.stringify(thread, null, 2))
  console.log(`[${runId}] wrote /tmp/verify-run-events.json and /tmp/verify-run-thread.json`)
} finally {
  await host.shutdown('verify-script-done')
  console.log(`[${runId}] host shut down`)
}
