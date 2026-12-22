import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  DesktopCredentialStore,
  DesktopNativeAuthController,
  parseDesktopAuthUser,
} from './native-auth.ts'

function memoryStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  }
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('session payload maps into a Desktop user record', () => {
  assert.deepEqual(
    parseDesktopAuthUser({
      user: {
        id: 'user-1',
        email: 'ada@noop.build',
        name: 'Ada',
        image: null,
      },
    }),
    { id: 'user-1', email: 'ada@noop.build', name: 'Ada', image: null }
  )
  assert.equal(parseDesktopAuthUser({ user: null }), null)
})

test('exchange stores tokens and hydrates the Noop user from the product BFF', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-native-auth-'))
  const requests: string[] = []
  try {
    const controller = new DesktopNativeAuthController({
      authServiceUrl: 'http://localhost:4299',
      productBffUrl: 'http://localhost:4302',
      callbackUrl: 'noop-desktop://auth/callback',
      store: new DesktopCredentialStore(root, memoryStorage()),
      fetch: async (input, init) => {
        const url = String(input)
        requests.push(`${init?.method ?? 'GET'} ${url}`)
        if (url.endsWith('/api/health')) {
          return jsonResponse(200, { ok: true, service: 'auth' })
        }
        if (url.endsWith('/api/desktop/auth/exchange')) {
          return jsonResponse(200, {
            data: {
              accessToken: 'access-1',
              refreshToken: 'refresh-1',
              accessTokenExpiresIn: 900,
              refreshTokenExpiresIn: 86_400,
            },
          })
        }
        if (url.endsWith('/api/web/session')) {
          assert.equal(
            (init?.headers as Record<string, string> | undefined)?.authorization,
            'Bearer access-1'
          )
          return jsonResponse(200, {
            session: { id: 'desktop:device-1', userId: 'user-1' },
            user: {
              id: 'user-1',
              email: 'ada@noop.build',
              name: 'Ada Lovelace',
              image: null,
            },
          })
        }
        throw new Error(`Unexpected fetch ${url}`)
      },
    })

    await controller.initialize()
    const loginUrl = await controller.prepareLoginUrl()
    const callback = new URL(new URL(loginUrl).searchParams.get('callbackURL')!)
    const state = callback.searchParams.get('state')
    assert.ok(state)
    const consumed = await controller.consumeDeepLink(
      `noop-desktop://auth/callback?code=one-time-code&state=${state}`
    )
    assert.equal(consumed, true)
    assert.deepEqual(controller.getStatus(), {
      state: 'signedIn',
      user: {
        id: 'user-1',
        email: 'ada@noop.build',
        name: 'Ada Lovelace',
        image: null,
      },
      message: null,
    })
    assert.equal(await controller.getAccessToken(), 'access-1')
    assert.ok(requests.some((entry) => entry.endsWith('/api/web/session')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('sign-in still succeeds when the product BFF user lookup fails', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-native-auth-userless-'))
  try {
    const controller = new DesktopNativeAuthController({
      authServiceUrl: 'http://localhost:4299',
      productBffUrl: 'http://localhost:4302',
      callbackUrl: 'noop-desktop://auth/callback',
      store: new DesktopCredentialStore(root, memoryStorage()),
      fetch: async (input) => {
        const url = String(input)
        if (url.endsWith('/api/health')) {
          return jsonResponse(200, { ok: true, service: 'auth' })
        }
        if (url.endsWith('/api/desktop/auth/exchange')) {
          return jsonResponse(200, {
            data: {
              accessToken: 'access-2',
              refreshToken: 'refresh-2',
              accessTokenExpiresIn: 900,
              refreshTokenExpiresIn: 86_400,
            },
          })
        }
        if (url.endsWith('/api/web/session')) {
          return jsonResponse(503, { error: 'unavailable' })
        }
        throw new Error(`Unexpected fetch ${url}`)
      },
    })
    await controller.initialize()
    const loginUrl = await controller.prepareLoginUrl()
    const callback = new URL(new URL(loginUrl).searchParams.get('callbackURL')!)
    const consumed = await controller.consumeDeepLink(
      `noop-desktop://auth/callback?code=one-time-code&state=${callback.searchParams.get('state')}`
    )
    assert.equal(consumed, true)
    assert.deepEqual(controller.getStatus(), {
      state: 'signedIn',
      user: null,
      message: null,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
