import { main } from './noop'

// Desktop runs this entry with ELECTRON_RUN_AS_NODE=1; it must not reach the
// harnesses the daemon spawns (each noop-orch shim sets it for itself).
delete process.env.ELECTRON_RUN_AS_NODE

// The `noop` executable: bin/noop.mjs from source, and the bundled dist/app-server/noop.mjs.
void main(process.argv.slice(2)).then((code) => {
  // Let piped stdout drain before exiting (pipes are asynchronous on macOS).
  process.stdout.write('', () => process.exit(code))
})
