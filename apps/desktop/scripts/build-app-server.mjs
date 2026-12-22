#!/usr/bin/env node
// Bundles the `noop` CLI (and with it the `noop app-server` daemon) into
// dist/app-server/noop.mjs, which the packaged app runs with
// ELECTRON_RUN_AS_NODE=1. Run after build:main (it clears dist/).
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(packageRoot, 'dist', 'app-server', 'noop.mjs')

await fs.rm(path.dirname(outfile), { recursive: true, force: true })
await build({
  absWorkingDir: packageRoot,
  entryPoints: [path.join(packageRoot, 'src', 'cli', 'bin.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  banner: {
    js: [
      '#!/usr/bin/env node',
      'import { createRequire as __noopCreateRequire } from "node:module";',
      'import { fileURLToPath as __noopFileURLToPath } from "node:url";',
      'import { dirname as __noopDirname } from "node:path";',
      'var require = __noopCreateRequire(import.meta.url);',
      'var __filename = __noopFileURLToPath(import.meta.url);',
      'var __dirname = __noopDirname(__filename);',
    ].join('\n'),
  },
  sourcemap: true,
})
await fs.chmod(outfile, 0o755)
