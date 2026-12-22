import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  DesktopClaudeAccountManager,
  LOCAL_CLAUDE_CLI_ACCOUNT_REF,
  parseClaudeAuthStatusIdentity,
} from './claude-account-manager.ts'
import { resolveNoopHome } from './noop-home.ts'

function memoryStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  }
}

type FakeChild = EventEmitter & {
  stdout: EventEmitter
  stderr: EventEmitter
  stdin: { writable: boolean; write: (data: string) => void; end: () => void }
  exitCode: number | null
  signalCode: string | null
  kill: (signal?: string) => void
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.exitCode = null
  child.signalCode = null
  child.stdin = { writable: true, write: () => undefined, end: () => undefined }
  child.kill = (signal) => {
    child.exitCode = null
    child.signalCode = signal ?? 'SIGTERM'
    child.emit('exit', null, child.signalCode)
  }
  return child
}

/** Fakes the two `claude` subprocess invocations the OAuth controller makes:
 * `setup-token` (prints a login URL, then waits for a pasted-back code on
 * stdin) and `auth status --json` (used once to fetch the signed-in identity).
 * `codeOutcome` decides what a submitted code does, mirroring the CLI's own
 * "accept or reject the pasted code" behavior. */
function fakeClaudeSpawn(options: {
  codeOutcome: (code: string) => { token: string } | { failExitCode: number }
}) {
  return ((binaryPath: string, args: readonly string[]) => {
    const child = fakeChild()
    if (args[0] === 'setup-token') {
      setImmediate(() => {
        child.stdout.emit('data', 'Open this URL to sign in: https://claude.com/cai/oauth/authorize?state=abc\n')
      })
      child.stdin.write = (data: string) => {
        const code = data.trim()
        const outcome = options.codeOutcome(code)
        setImmediate(() => {
          if ('token' in outcome) {
            child.stdout.emit('data', `Success! Token: ${outcome.token}\n`)
            child.exitCode = 0
            child.emit('exit', 0, null)
          } else {
            child.exitCode = outcome.failExitCode
            child.emit('exit', outcome.failExitCode, null)
          }
        })
      }
    } else if (args[0] === 'auth' && args[1] === 'status') {
      setImmediate(() => {
        child.stdout.emit(
          'data',
          JSON.stringify({ account: { email: 'ada@example.com', subscriptionType: 'max' } })
        )
        child.exitCode = 0
        child.emit('exit', 0, null)
      })
    } else {
      setImmediate(() => {
        child.exitCode = 1
        child.emit('exit', 1, null)
      })
    }
    return child as unknown as ReturnType<typeof import('node:child_process').spawn>
  }) satisfies typeof import('node:child_process').spawn
}

async function withManager(
  run: (manager: DesktopClaudeAccountManager) => Promise<void>,
  overrides: Partial<ConstructorParameters<typeof DesktopClaudeAccountManager>[0]> = {}
) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-claude-accounts-'))
  try {
    const manager = new DesktopClaudeAccountManager({
      noopHome: resolveNoopHome({ homePath: root }),
      safeStorage: memoryStorage(),
      ...overrides,
    })
    await manager.initialize()
    await run(manager)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('adding the first account makes it the default', async () => {
  await withManager(async (manager) => {
    const status = await manager.add({ apiKey: 'sk-ant-first', label: 'Work' })
    assert.equal(status.accounts.length, 1)
    assert.equal(status.defaultAccountRef, status.accounts[0]!.accountRef)
    assert.equal(status.accounts[0]!.label, 'Work')
    assert.equal(status.accounts[0]!.status, 'connected')
  })
})

test('a second account does not steal the default', async () => {
  await withManager(async (manager) => {
    const first = await manager.add({ apiKey: 'sk-ant-first' })
    const second = await manager.add({ apiKey: 'sk-ant-second' })
    assert.equal(second.defaultAccountRef, first.accounts[0]!.accountRef)
    assert.equal(second.accounts.length, 2)
  })
})

test('removing the default account promotes the next one', async () => {
  await withManager(async (manager) => {
    const first = await manager.add({ apiKey: 'sk-ant-first' })
    const second = await manager.add({ apiKey: 'sk-ant-second' })
    const afterRemove = await manager.remove(first.accounts[0]!.accountRef)
    assert.equal(afterRemove.accounts.length, 1)
    assert.equal(afterRemove.defaultAccountRef, second.accounts[1]!.accountRef)
  })
})

test('setDefault switches the default account', async () => {
  await withManager(async (manager) => {
    const first = await manager.add({ apiKey: 'sk-ant-first' })
    const second = await manager.add({ apiKey: 'sk-ant-second' })
    const switched = await manager.setDefault(second.accounts[1]!.accountRef)
    assert.equal(switched.defaultAccountRef, second.accounts[1]!.accountRef)
    assert.notEqual(switched.defaultAccountRef, first.accounts[0]!.accountRef)
  })
})

test('runtimeAccounts decrypts each account key and derives its isolated home dir', async () => {
  await withManager(async (manager) => {
    const status = await manager.add({ apiKey: 'sk-ant-runtime-key' })
    const accountRef = status.accounts[0]!.accountRef
    const runtime = await manager.runtimeAccounts()
    assert.equal(runtime.length, 1)
    assert.equal(runtime[0]!.accountRef, accountRef)
    assert.deepEqual(runtime[0]!.credential, { type: 'apiKey', apiKey: 'sk-ant-runtime-key' })
    assert.equal(runtime[0]!.configRef, `claude-account:${accountRef}`)
    assert.match(runtime[0]!.claudeConfigDir, /drivers[/\\]claude[/\\]/)
  })
})

test('OAuth login: pasting the code creates an oauth account with the fetched identity', async () => {
  await withManager(
    async (manager) => {
      const started = await manager.startOAuthLogin()
      assert.equal(started.login.state, 'waiting')
      assert.equal(started.login.state === 'waiting' && started.login.verificationUrl, 'https://claude.com/cai/oauth/authorize?state=abc')

      const status = await manager.submitOAuthCode('the-pasted-code')
      assert.equal(status.login.state, 'idle')
      assert.equal(status.accounts.length, 1)
      assert.equal(status.accounts[0]!.kind, 'oauth')
      assert.equal(status.accounts[0]!.email, 'ada@example.com')
      assert.equal(status.accounts[0]!.planType, 'max')
      assert.equal(status.defaultAccountRef, status.accounts[0]!.accountRef)

      const runtime = await manager.runtimeAccounts()
      assert.deepEqual(runtime[0]!.credential, {
        type: 'oauth',
        oauthToken: 'sk-ant-oat01-fake-token-1234567890',
      })
    },
    {
      resolveBinaryPath: async () => '/usr/local/bin/claude',
      spawn: fakeClaudeSpawn({
        codeOutcome: (code) =>
          code === 'the-pasted-code' ? { token: 'sk-ant-oat01-fake-token-1234567890' } : { failExitCode: 1 },
      }),
    }
  )
})

test('OAuth login: a rejected code surfaces as a login error and adds no account', async () => {
  await withManager(
    async (manager) => {
      await manager.startOAuthLogin()
      await assert.rejects(manager.submitOAuthCode('wrong-code'))
      const status = manager.status()
      assert.equal(status.login.state, 'error')
      assert.equal(status.accounts.length, 0)
    },
    {
      resolveBinaryPath: async () => '/usr/local/bin/claude',
      spawn: fakeClaudeSpawn({
        codeOutcome: () => ({ failExitCode: 1 }),
      }),
    }
  )
})

test('OAuth login: canceling before a code is submitted returns to idle with no account', async () => {
  await withManager(
    async (manager) => {
      await manager.startOAuthLogin()
      const status = await manager.cancelOAuthLogin()
      assert.equal(status.login.state, 'idle')
      assert.equal(status.accounts.length, 0)
    },
    {
      resolveBinaryPath: async () => '/usr/local/bin/claude',
      spawn: fakeClaudeSpawn({
        codeOutcome: () => ({ failExitCode: 1 }),
      }),
    }
  )
})

test('OAuth login: missing Claude CLI surfaces a clear error', async () => {
  await withManager(
    async (manager) => {
      await assert.rejects(manager.startOAuthLogin(), /Claude Code is not installed/)
    },
    { resolveBinaryPath: async () => null }
  )
})

test('registry persists across a fresh manager instance (restart)', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-claude-accounts-'))
  try {
    const first = new DesktopClaudeAccountManager({
      noopHome: resolveNoopHome({ homePath: root }),
      safeStorage: memoryStorage(),
    })
    await first.initialize()
    const added = await first.add({ apiKey: 'sk-ant-persisted', label: 'Persisted' })

    const second = new DesktopClaudeAccountManager({
      noopHome: resolveNoopHome({ homePath: root }),
      safeStorage: memoryStorage(),
    })
    const restarted = await second.initialize()
    assert.equal(restarted.accounts.length, 1)
    assert.equal(restarted.accounts[0]!.accountRef, added.accounts[0]!.accountRef)
    assert.equal(restarted.accounts[0]!.label, 'Persisted')
    assert.equal(restarted.defaultAccountRef, added.defaultAccountRef)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('removing an unknown account throws', async () => {
  await withManager(async (manager) => {
    await assert.rejects(manager.remove('does-not-exist'), /does not exist/)
  })
})


test('parseClaudeAuthStatusIdentity accepts top-level and nested account shapes, including banners', () => {
  assert.deepEqual(
    parseClaudeAuthStatusIdentity(
      JSON.stringify({
        loggedIn: true,
        email: 'ada@example.com',
        subscriptionType: 'max',
      })
    ),
    { loggedIn: true, email: 'ada@example.com', planType: 'max' }
  )
  assert.deepEqual(
    parseClaudeAuthStatusIdentity(
      'Checking for updates...\n' +
        JSON.stringify({
          loggedIn: true,
          account: { email: 'ada@example.com', subscriptionType: 'pro' },
        })
    ),
    { loggedIn: true, email: 'ada@example.com', planType: 'pro' }
  )
  assert.equal(parseClaudeAuthStatusIdentity('not json').loggedIn, null)
})

function localCliDetectOverrides(options: {
  loggedIn?: boolean
  exitCode?: number
  stdout?: string
  hang?: boolean
  captured?: { args?: readonly string[]; env?: NodeJS.ProcessEnv }
}) {
  const spawn: typeof import('node:child_process').spawn = ((
    _binaryPath: string,
    args: readonly string[],
    spawnOptions?: { env?: NodeJS.ProcessEnv }
  ) => {
    if (options.captured) {
      options.captured.args = args
      options.captured.env = spawnOptions?.env
    }
    const child = fakeChild()
    if (options.hang) return child as unknown as ReturnType<typeof import('node:child_process').spawn>
    setImmediate(() => {
      const body =
        options.stdout ??
        JSON.stringify({
          loggedIn: options.loggedIn ?? true,
          email: 'ada@example.com',
          subscriptionType: 'max',
        })
      child.stdout.emit('data', body)
      child.exitCode = options.exitCode ?? 0
      child.emit('exit', options.exitCode ?? 0, null)
    })
    return child as unknown as ReturnType<typeof import('node:child_process').spawn>
  }) as typeof import('node:child_process').spawn
  return {
    detectLocalCli: true,
    resolveBinaryPath: async () => '/usr/local/bin/claude',
    env: {
      PATH: '/usr/bin',
      ANTHROPIC_API_KEY: 'sk-host-user-key',
      CLAUDE_CONFIG_DIR: '/tmp/user-claude-home',
    },
    spawn,
  } satisfies Partial<ConstructorParameters<typeof DesktopClaudeAccountManager>[0]>
}

test('detectLocalCli lists claude-local as the default when auth status confirms a login', async () => {
  const captured: { args?: readonly string[]; env?: NodeJS.ProcessEnv } = {}
  await withManager(
    async (manager) => {
      const status = manager.status()
      assert.equal(status.defaultAccountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
      assert.equal(status.accounts.length, 1)
      assert.equal(status.accounts[0]!.accountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
      assert.equal(status.accounts[0]!.kind, 'localCli')
      assert.equal(status.accounts[0]!.isLocal, true)
      assert.equal(status.accounts[0]!.isDefault, true)
      assert.equal(status.accounts[0]!.email, 'ada@example.com')
      assert.equal(status.accounts[0]!.planType, 'max')
      assert.equal(status.accounts[0]!.authHint ?? null, null)
      const runtime = await manager.runtimeAccounts()
      assert.equal(runtime.length, 1)
      assert.equal(runtime[0]!.accountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
      assert.deepEqual(runtime[0]!.credential, { type: 'localCli' })
      assert.match(runtime[0]!.claudeConfigDir, /\.claude$/)
    },
    localCliDetectOverrides({ captured })
  )
  assert.deepEqual(captured.args, ['auth', 'status', '--json'])
  // The user's own claude is probed with their env as-is.
  assert.equal(captured.env?.ANTHROPIC_API_KEY, 'sk-host-user-key')
  assert.equal(captured.env?.CLAUDE_CONFIG_DIR, '/tmp/user-claude-home')
  assert.equal(captured.env?.PATH, '/usr/bin')
})

test('detectLocalCli still exposes claude-local when auth status is inconclusive', async () => {
  await withManager(async (manager) => {
    const status = manager.status()
    assert.equal(status.defaultAccountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
    assert.equal(status.accounts.length, 1)
    assert.equal(status.accounts[0]!.kind, 'localCli')
    assert.equal(status.accounts[0]!.isDefault, true)
    assert.ok(status.accounts[0]!.authHint)
    const runtime = await manager.runtimeAccounts()
    assert.equal(runtime.length, 1)
    assert.deepEqual(runtime[0]!.credential, { type: 'localCli' })
  }, localCliDetectOverrides({ exitCode: 1, stdout: 'OAuth session expired and could not be refreshed' }))
})

test('detectLocalCli still exposes claude-local when the CLI reports signed out', async () => {
  await withManager(async (manager) => {
    const status = manager.status()
    assert.equal(status.accounts[0]!.accountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
    assert.match(status.accounts[0]!.authHint ?? '', /claude auth login/)
    assert.equal((await manager.runtimeAccounts()).length, 1)
  }, localCliDetectOverrides({ loggedIn: false }))
})

test('detectLocalCli does not list an account when the Claude binary is missing', async () => {
  await withManager(
    async (manager) => {
      const status = manager.status()
      assert.equal(status.accounts.length, 0)
      assert.equal(status.defaultAccountRef, null)
      assert.equal((await manager.runtimeAccounts()).length, 0)
    },
    { detectLocalCli: true, resolveBinaryPath: async () => null }
  )
})

test('adding a managed account does not steal the default from the local CLI', async () => {
  await withManager(
    async (manager) => {
      const added = await manager.add({ apiKey: 'sk-ant-extra', label: 'Work' })
      assert.equal(added.defaultAccountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
      assert.equal(added.accounts[0]!.accountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
      assert.equal(added.accounts[0]!.isDefault, true)
      const managed = added.accounts.find((account) => account.kind === 'apiKey')
      assert.ok(managed)
      assert.equal(managed!.isDefault, false)
      const switched = await manager.setDefault(managed!.accountRef)
      assert.equal(switched.defaultAccountRef, managed!.accountRef)
      const restored = await manager.setDefault(LOCAL_CLAUDE_CLI_ACCOUNT_REF)
      assert.equal(restored.defaultAccountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
      const afterRemove = await manager.remove(managed!.accountRef)
      assert.equal(afterRemove.defaultAccountRef, LOCAL_CLAUDE_CLI_ACCOUNT_REF)
      assert.equal(afterRemove.accounts.length, 1)
    },
    localCliDetectOverrides({})
  )
})

test('each account lists the models its Claude CLI reports, read with that account credential', async () => {
  const reads: Array<{ binaryPath: string; env: NodeJS.ProcessEnv }> = []
  let modelsChanged!: () => void
  const changed = new Promise<void>((resolve) => {
    modelsChanged = resolve
  })
  await withManager(
    async (manager) => {
      await manager.add({ apiKey: 'sk-ant-models-key', accountRef: 'acct-models' })
      await changed
      const account = manager.status().accounts.find((a) => a.accountRef === 'acct-models')!
      assert.deepEqual(
        account.models.map((model) => model.value),
        ['default', 'haiku']
      )
      assert.equal(account.modelsError, null)
      assert.deepEqual(manager.models('acct-models'), account.models)
    },
    {
      resolveBinaryPath: async () => '/usr/local/bin/claude',
      env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'host-key' },
      readModels: async (input) => {
        reads.push(input)
        return [
          { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: '' },
          { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: '' },
        ]
      },
      onModelsChange: () => modelsChanged(),
    }
  )
  assert.equal(reads.length, 1)
  assert.equal(reads[0]!.binaryPath, '/usr/local/bin/claude')
  assert.equal(reads[0]!.env.ANTHROPIC_API_KEY, 'sk-ant-models-key')
  assert.match(reads[0]!.env.CLAUDE_CONFIG_DIR ?? '', /acct-models/)
  assert.equal(reads[0]!.env.PATH, '/usr/bin')
})
