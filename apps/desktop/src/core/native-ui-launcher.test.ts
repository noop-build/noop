import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { NativeUiLauncher, type NativeUiExit } from './native-ui-launcher'

class FakeChild extends EventEmitter {
  signals: Array<NodeJS.Signals | undefined> = []
  kill(signal?: NodeJS.Signals) {
    this.signals.push(signal)
    return true
  }
}

function setup(options: { exists?: boolean } = {}) {
  const exits: NativeUiExit[] = []
  const spawned: Array<{ bin: string; args: string[]; child: FakeChild }> = []
  const launcher = new NativeUiLauncher({
    bin: () => '/bin/noop_native',
    exists: () => options.exists ?? true,
    spawn: (bin, args) => {
      const child = new FakeChild()
      spawned.push({ bin, args, child })
      return child
    },
    onExit: (exit) => exits.push(exit),
  })
  return { launcher, exits, spawned }
}

test('a missing binary is an error and spawns nothing', () => {
  const { launcher, spawned } = setup({ exists: false })
  assert.deepEqual(launcher.start('/run/app-server.sock'), {
    ok: false,
    error: 'Native UI binary not found. See apps/native/README.md.',
  })
  assert.equal(spawned.length, 0)
  assert.equal(launcher.running(), false)
})

test('exit 75 asks for the classic UI', () => {
  const { launcher, exits, spawned } = setup()
  assert.deepEqual(launcher.start('/run/app-server.sock'), { ok: true })
  assert.deepEqual(spawned[0]!.args, ['--socket', '/run/app-server.sock'])
  assert.equal(launcher.running(), true)
  spawned[0]!.child.emit('exit', 75)
  assert.deepEqual(exits, ['switch-to-classic'])
  assert.equal(launcher.running(), false)
})

const UNSET_CLASSIC = {
  thread: null,
  group: null,
  leftSidebarWidth: null,
  rightSidebarWidth: null,
  rightSidebarTab: null,
  rightSidebarOpen: null,
}

test("the classic UI's chat, group and sidebar layout are passed as args", () => {
  const { launcher, spawned } = setup()
  launcher.start('/run/app-server.sock', {
    thread: 'thread_1',
    group: 'team_1',
    leftSidebarWidth: '300',
    rightSidebarWidth: '9999',
    rightSidebarTab: 'browser',
    rightSidebarOpen: 'false',
  })
  assert.deepEqual(spawned[0]!.args, [
    '--socket',
    '/run/app-server.sock',
    '--thread',
    'thread_1',
    '--group',
    'team_1',
    '--left-sidebar-width',
    '300',
    '--right-sidebar-width',
    '920',
    '--right-sidebar-tab',
    'browser',
    '--right-sidebar-open',
    'false',
  ])
})

test("unset classic values pass the renderer's defaults", () => {
  const { launcher, spawned } = setup()
  launcher.start('/run/app-server.sock', { ...UNSET_CLASSIC, rightSidebarWidth: 'abc' })
  assert.deepEqual(spawned[0]!.args, [
    '--socket',
    '/run/app-server.sock',
    '--left-sidebar-width',
    '256',
    '--right-sidebar-width',
    '340',
    '--right-sidebar-tab',
    'canvas',
  ])
})

test('exit 0 is a normal close', () => {
  const { launcher, exits, spawned } = setup()
  launcher.start('/run/app-server.sock')
  spawned[0]!.child.emit('exit', 0)
  assert.deepEqual(exits, ['closed'])
})

test('a non-zero exit or a signal is a crash', () => {
  const { launcher, exits, spawned } = setup()
  launcher.start('/run/app-server.sock')
  spawned[0]!.child.emit('exit', 101)
  launcher.start('/run/app-server.sock')
  spawned[1]!.child.emit('exit', null)
  assert.deepEqual(exits, ['crashed', 'crashed'])
})

test('stop SIGTERMs the child and does not report its exit', () => {
  const { launcher, exits, spawned } = setup()
  launcher.start('/run/app-server.sock')
  launcher.stop()
  assert.deepEqual(spawned[0]!.child.signals, ['SIGTERM'])
  assert.equal(launcher.running(), false)
  spawned[0]!.child.emit('exit', null)
  assert.deepEqual(exits, [])
})

test('a bridge starts before the child, is passed as --desktop-socket, and stops with it', () => {
  const calls: string[] = []
  const spawned: Array<{ args: string[]; child: FakeChild }> = []
  const launcher = new NativeUiLauncher({
    bin: () => '/bin/noop_native',
    exists: () => true,
    spawn: (_bin, args) => {
      calls.push('spawn')
      const child = new FakeChild()
      spawned.push({ args, child })
      return child
    },
    onExit: () => calls.push('exit'),
    bridge: {
      start: () => {
        calls.push('bridge-start')
        return '/run/desktop-bridge-1.sock'
      },
      stop: () => calls.push('bridge-stop'),
    },
  })
  launcher.start('/run/app-server-1.sock')
  assert.deepEqual(spawned[0]!.args, ['--socket', '/run/app-server-1.sock', '--desktop-socket', '/run/desktop-bridge-1.sock'])
  spawned[0]!.child.emit('exit', 75)
  launcher.start('/run/app-server-1.sock')
  launcher.stop()
  assert.deepEqual(calls, ['bridge-start', 'spawn', 'bridge-stop', 'exit', 'bridge-start', 'spawn', 'bridge-stop'])
})
