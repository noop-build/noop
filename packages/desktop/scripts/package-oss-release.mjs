import spawn from 'cross-spawn'

const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const arguments_ = process.argv.slice(2)
const unsigned = arguments_.length === 1 && arguments_[0] === '--unsigned'

if (arguments_.length > 0 && !unsigned) {
  throw new Error('Usage: package-oss-release.mjs [--unsigned]')
}

await run(['run', 'package:prepare'], {
  ...process.env,
  NOOP_DESKTOP_LOGIN_ENABLED: 'false',
})
await run(
  [
    'exec',
    'electron-builder',
    '--publish',
    'never',
    `--config.forceCodeSigning=${unsigned ? 'false' : 'true'}`,
    `--config.mac.notarize=${unsigned ? 'false' : 'true'}`,
    ...(unsigned
      ? [
          '--config.mac.identity=null',
          '--config.mac.hardenedRuntime=false',
        ]
      : []),
    '--config.directories.output=release-oss',
    '--config.artifactName=${productName}-${version}-oss-${os}-${arch}.${ext}',
  ],
  process.env
)

function run(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`Command failed code=${code} signal=${signal}`))
    })
  })
}
