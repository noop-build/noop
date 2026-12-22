import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DesktopThreadRecapService } from './thread-recap-service'

test('DesktopThreadRecapService executes concurrent recaps via Noop free cloud endpoint and deduplicates Fibonacci milestones', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'noop-recap-test-'))
  try {
    const calls: Array<{ url: string; body: unknown }> = []
    let notifyCount = 0

    const service = new DesktopThreadRecapService({
      stateDirectory: tmpDir,
      openCodeHome: path.join(tmpDir, 'opencode'),
      claudeDriversRoot: path.join(tmpDir, 'claude'),
      getProductBffUrl: () => 'https://api.noop.build',
      onChange: () => {
        notifyCount += 1
      },
      fetch: (async (input, init) => {
        const url = String(input)
        const body = init?.body ? JSON.parse(String(init.body)) : null
        calls.push({ url, body })
        return new Response(
          JSON.stringify({
            title: `AI Title ${calls.length}`,
            recap: `Concise AI recap #${calls.length}: stripped tool calls, verified Canvas tree layout and Fibonacci triggers.`,
            model: 'deepseek-chat',
            free: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }) as typeof fetch,
    })

    await service.initialize()

    // 1. Enqueue Turn 1 initial prompt (`prompt:1`) -> immediately seeds deterministic text & triggers async cloud call
    const seedSnap = service.syncThreads([
      {
        threadId: 'thread-alpha',
        milestoneKey: 'prompt:1',
        totalTurnCount: 1,
        completedTurnCount: 0,
        nativeTitle: null,
        goalObjective: null,
        turns: [{ turnNumber: 1, status: 'inProgress', user: 'Build Canvas recap', assistant: '' }],
      },
    ])
    assert.equal(seedSnap.recaps['thread-alpha']?.source, 'filtered-digest')

    // Wait for async worker to settle
    for (let i = 0; i < 30; i++) {
      if (service.snapshot().generatingThreadIds.length === 0 && calls.length === 1) {
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }

    const settled1 = service.snapshot().recaps['thread-alpha']
    assert.ok(settled1)
    assert.equal(settled1.source, 'noop-cloud')
    assert.equal(settled1.milestoneKey, 'prompt:1')
    assert.equal(settled1.model, 'deepseek-chat')
    assert.ok(settled1.recap.includes('Concise AI recap #1'))
    assert.ok(notifyCount > 0)

    // 2. Re-syncing the exact same milestone (`prompt:1`) is a strict no-op (0 extra network calls!)
    service.syncThreads([
      {
        threadId: 'thread-alpha',
        milestoneKey: 'prompt:1',
        totalTurnCount: 1,
        completedTurnCount: 0,
        nativeTitle: null,
        goalObjective: null,
        turns: [{ turnNumber: 1, status: 'inProgress', user: 'Build Canvas recap', assistant: '' }],
      },
    ])
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(calls.length, 1)

    // 3. Advancing to `turn:1` triggers a fresh concurrent recap!
    service.syncThreads([
      {
        threadId: 'thread-alpha',
        milestoneKey: 'turn:1',
        totalTurnCount: 1,
        completedTurnCount: 1,
        nativeTitle: 'Canvas Recap Feature',
        goalObjective: null,
        turns: [
          {
            turnNumber: 1,
            status: 'completed',
            user: 'Build Canvas recap',
            assistant: 'Added Fibonacci recap scheduler.',
          },
        ],
      },
    ])

    for (let i = 0; i < 30; i++) {
      if (service.snapshot().generatingThreadIds.length === 0 && calls.length === 2) {
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }

    const settled2 = service.snapshot().recaps['thread-alpha']
    assert.equal(settled2?.milestoneKey, 'turn:1')
    // Preserves native SDK title when present!
    assert.equal(settled2?.title, 'Canvas Recap Feature')
    assert.ok(settled2?.recap.includes('Concise AI recap #2'))

    service.dispose()
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('nativeSessionBinding reads the orchestration worker bindings, which are keyed by session id', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'noop-recap-binding-'))
  const { DatabaseSync } = await import('node:sqlite')
  try {
    const service = new DesktopThreadRecapService({
      stateDirectory: tmpDir,
      openCodeHome: path.join(tmpDir, 'opencode'),
      claudeDriversRoot: path.join(tmpDir, 'claude'),
      getProductBffUrl: () => 'https://api.noop.build',
      onChange: () => undefined,
    })
    // Not written yet: no binding.
    assert.equal(service.nativeSessionBinding('thread-1'), null)
    const db = new DatabaseSync(path.join(tmpDir, 'orchestration-worker.sqlite'))
    db.exec('CREATE TABLE runtime_state (singleton INTEGER PRIMARY KEY, state_json TEXT NOT NULL)')
    db.prepare('INSERT INTO runtime_state (singleton, state_json) VALUES (1, ?)').run(
      JSON.stringify({
        sessionBindings: {
          'thread-1': { sessionId: 'thread-1', nativeSessionId: 'codex-thread-abc', generationFence: 'f', driverId: 'codex', status: 'active' },
        },
      })
    )
    db.close()
    // A thread missing from the cache is read again right away.
    assert.deepEqual(service.nativeSessionBinding('thread-1'), { nativeSessionId: 'codex-thread-abc', driverId: 'codex' })
    assert.equal(service.nativeSessionBinding('thread-2'), null)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})
