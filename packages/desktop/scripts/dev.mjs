import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const electronBinary = require('electron')
const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)
const rendererHost = '127.0.0.1'
const configuredPort = Number.parseInt(
  process.env.NOOP_DESKTOP_RENDERER_PORT || process.env.PORT || '5247',
  10
)
const rendererPort =
  Number.isInteger(configuredPort) &&
  configuredPort >= 0 &&
  configuredPort <= 65_535
    ? configuredPort
    : 5247

let electronProcess
let shuttingDown = false

const rendererServer = await createServer({
  configFile: path.join(packageRoot, 'vite.config.ts'),
  server: {
    host: rendererHost,
    port: rendererPort,
    strictPort: rendererPort !== 0,
  },
})

async function shutdown(exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true

  if (electronProcess && electronProcess.exitCode === null) {
    electronProcess.kill('SIGTERM')
  }
  await rendererServer.close()
  process.exitCode = exitCode
}

try {
  await rendererServer.listen()
  rendererServer.printUrls()

  const rendererUrl = rendererServer.resolvedUrls?.local?.[0]
  if (!rendererUrl) {
    throw new Error('Desktop renderer development URL was not resolved.')
  }

  electronProcess = spawn(
    electronBinary,
    [path.join(packageRoot, 'dist/main.js'), ...process.argv.slice(2)],
    {
      cwd: packageRoot,
      env: {
        ...process.env,
        NOOP_DESKTOP_RENDERER_URL: rendererUrl,
      },
      stdio: 'inherit',
    }
  )

  electronProcess.once('error', async (error) => {
    console.error('Failed to start Electron:', error)
    await shutdown(1)
  })
  electronProcess.once('exit', async (code, signal) => {
    if (shuttingDown) return
    const exitCode = signal ? 1 : (code ?? 0)
    await shutdown(exitCode)
  })
} catch (error) {
  console.error(error)
  await shutdown(1)
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void shutdown()
  })
}
