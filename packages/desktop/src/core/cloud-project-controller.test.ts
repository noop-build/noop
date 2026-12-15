import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildCloudWorkspaceFileTree,
  DEFAULT_CLOUD_AGENT_MODEL_ID,
  DesktopCloudProjectController,
  sanitizeCloudAgentProtocolEnvelope,
} from './cloud-project-controller'

test('buildCloudWorkspaceFileTree synthesizes sorted directory hierarchy and filters ignored folders', () => {
  const result = buildCloudWorkspaceFileTree([
    'package.json',
    'node_modules/react/index.js',
    '.git/HEAD',
    'src/components/App.tsx',
    'src/index.ts',
  ])

  assert.equal(result.truncated, false)
  assert.deepEqual(
    result.files.map((f) => ({
      path: f.relativePath,
      kind: f.kind,
      depth: f.depth,
    })),
    [
      { path: 'src', kind: 'directory', depth: 1 },
      { path: 'src/components', kind: 'directory', depth: 2 },
      { path: 'src/components/App.tsx', kind: 'file', depth: 3 },
      { path: 'src/index.ts', kind: 'file', depth: 2 },
      { path: 'package.json', kind: 'file', depth: 1 },
    ]
  )
})

test('sanitizeCloudAgentProtocolEnvelope strips local accountRef and normalizes modelRef', () => {
  const started = sanitizeCloudAgentProtocolEnvelope({
    jsonrpc: '2.0',
    id: 1,
    method: 'thread/start',
    params: {
      projectId: 'proj-123',
      accountRef: 'claude:local-slot',
      modelRef: 'claude-sonnet-local',
      idempotencyKey: 'idem-1',
    },
  })
  assert.deepEqual(started.params, {
    projectId: 'proj-123',
    modelRef: DEFAULT_CLOUD_AGENT_MODEL_ID,
    idempotencyKey: 'idem-1',
  })

  const turn = sanitizeCloudAgentProtocolEnvelope({
    jsonrpc: '2.0',
    id: 2,
    method: 'turn/start',
    params: {
      threadId: 'thread-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'hi' }] },
      options: { modelRef: 'local-only-model', reasoningEffort: 'high' },
      idempotencyKey: 'idem-2',
    },
  })
  assert.deepEqual(turn.params, {
    threadId: 'thread-1',
    input: { schemaVersion: '1', parts: [{ type: 'text', text: 'hi' }] },
    options: { reasoningEffort: 'high' },
    idempotencyKey: 'idem-2',
  })
})

test('DesktopCloudProjectController lists, creates, selects cloud projects and proxies agent-protocol with Bearer token', async () => {
  const requests: Array<{ url: string; method: string; auth: string | null }> =
    []

  const fakeFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString()
    const headers = new Headers(init?.headers)
    requests.push({
      url,
      method: init?.method ?? 'GET',
      auth: headers.get('authorization'),
    })

    if (url.endsWith('/api/dashboard/sessions')) {
      return Response.json({
        projects: [
          {
            id: 'cloud-uuid-1',
            title: 'Cloud Demo App',
            name: 'demo-app',
            sandboxId: 'sbx-1',
            port: 3685,
            updatedAt: '2026-11-12T00:00:00.000Z',
            createdAt: '2026-11-12T00:00:00.000Z',
          },
        ],
      })
    }
    if (url.endsWith('/api/user/sandbox')) {
      return Response.json({ actualState: 'ready', desiredState: 'running' })
    }
    if (url.endsWith('/api/user/sandbox/presence')) {
      return Response.json({
        billingState: 'active',
        sandbox: { id: 'sbx-1', disposition: 'reused' },
      })
    }
    if (url.includes('/api/sandbox/files')) {
      return Response.json({
        files: ['README.md', 'src/main.tsx'],
        workspaceRoot: '/workspace/cloud-uuid-1',
      })
    }
    if (url.includes('/sandbox/status')) {
      return Response.json({
        sandbox: { status: 'ready', sandboxId: 'sbx-1' },
      })
    }
    if (url.endsWith('/api/agent-protocol')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number | string
        method?: string
      }
      if (body.method === 'initialized') {
        return new Response(null, { status: 204 })
      }
      if (body.method === 'initialize') {
        return Response.json({
          jsonrpc: '2.0',
          id: body.id ?? 1,
          result: {
            protocolVersion: '1',
            server: { name: 'noop-cloud-product-bff', version: '0.1.0' },
          },
        })
      }
      return Response.json({
        jsonrpc: '2.0',
        id: body.id ?? 2,
        result: { threads: [] },
      })
    }
    return new Response('Not found', { status: 404 })
  }

  const controller = new DesktopCloudProjectController({
    productBffUrl: 'https://bff.noop.test',
    getAccessToken: async () => 'tok_desktop_123',
    isSignedIn: () => true,
    fetch: fakeFetch,
  })

  try {
    const status = await controller.refresh()
    assert.equal(status.available, true)
    assert.equal(status.signedIn, true)
    assert.equal(status.projects.length, 1)
    assert.equal(status.projects[0]?.displayName, 'Cloud Demo App')
    assert.equal(status.projects[0]?.kind, 'cloud')

    await controller.selectProject('cloud-uuid-1')

    const rpcRes = (await controller.sendAgentProtocolEnvelope({
      jsonrpc: '2.0',
      id: 99,
      method: 'thread/list',
      params: { projectId: 'cloud-uuid-1' },
    })) as { result?: { threads?: unknown[] } }
    assert.deepEqual(rpcRes.result?.threads, [])
    assert.ok(requests.every((r) => r.auth === 'Bearer tok_desktop_123'))
  } finally {
    controller.dispose()
  }
})
