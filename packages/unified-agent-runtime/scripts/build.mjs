#!/usr/bin/env node

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)
const outDir = path.join(packageRoot, 'dist')

await fs.rm(outDir, { recursive: true, force: true })
await fs.mkdir(outDir, { recursive: true })

// 1. Isomorphic catalog (zero Node builtins; safe for browser, Electron main CJS, and Node ESM)
await Promise.all([
  build({
    absWorkingDir: packageRoot,
    entryPoints: [path.join(packageRoot, 'src/catalog.ts')],
    outfile: path.join(outDir, 'catalog.mjs'),
    bundle: true,
    platform: 'neutral',
    target: 'es2022',
    format: 'esm',
    sourcemap: true,
  }),
  build({
    absWorkingDir: packageRoot,
    entryPoints: [path.join(packageRoot, 'src/catalog.ts')],
    outfile: path.join(outDir, 'catalog.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    sourcemap: true,
  }),
])

// 1b. Node-only Skills & MCP Unifier (zero driver SDK transitive dependencies; safe for Electron main CJS and Node ESM)
await Promise.all([
  build({
    absWorkingDir: packageRoot,
    entryPoints: [path.join(packageRoot, 'src/unifier.ts')],
    outfile: path.join(outDir, 'unifier.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    sourcemap: true,
  }),
  build({
    absWorkingDir: packageRoot,
    entryPoints: [path.join(packageRoot, 'src/unifier.ts')],
    outfile: path.join(outDir, 'unifier.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    sourcemap: true,
  }),
])

// 1c. Node-only harness environments (shared with Desktop model listers; no driver SDKs)
await Promise.all(
  [
    ['harness-environment.mjs', 'esm'],
    ['harness-environment.cjs', 'cjs'],
  ].map(([outfile, format]) =>
    build({
      absWorkingDir: packageRoot,
      entryPoints: [path.join(packageRoot, 'src/harness-environment.ts')],
      outfile: path.join(outDir, outfile),
      bundle: true,
      platform: 'node',
      target: 'node22',
      format,
      sourcemap: true,
    })
  )
)

// 2. Full Node/Sandbox unified runtime (drivers + router + factory)
// Self-contained bundle with createRequire banner so pnpm strict isolation never leaks transitive peers.
const banner = {
  js: [
    'import { createRequire as __noopUnifiedCreateRequire } from "node:module";',
    'var require = __noopUnifiedCreateRequire(import.meta.url);',
  ].join('\n'),
}

await Promise.all([
  build({
    absWorkingDir: packageRoot,
    entryPoints: [path.join(packageRoot, 'src/index.ts')],
    outfile: path.join(outDir, 'index.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    banner,
    sourcemap: true,
  }),
  build({
    absWorkingDir: packageRoot,
    entryPoints: [path.join(packageRoot, 'src/index.ts')],
    outfile: path.join(outDir, 'index.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    sourcemap: true,
  }),
])

// 3. Emit dual ESM (.d.mts) and CJS (.d.cts) declaration entrypoints so Node16/CJS and Bundler/ESM both resolve cleanly
await Promise.all([
  fs.writeFile(
    path.join(outDir, 'catalog.d.mts'),
    "export * from '../src/catalog.js'\n",
    'utf8'
  ),
  fs.writeFile(
    path.join(outDir, 'catalog.d.cts'),
    "export * from '../src/catalog'\n",
    'utf8'
  ),
  fs.writeFile(
    path.join(outDir, 'unifier.d.mts'),
    "export * from '../src/unifier.js'\n",
    'utf8'
  ),
  fs.writeFile(
    path.join(outDir, 'unifier.d.cts'),
    "export * from '../src/unifier'\n",
    'utf8'
  ),
  fs.writeFile(
    path.join(outDir, 'harness-environment.d.mts'),
    "export * from '../src/harness-environment.js'\n",
    'utf8'
  ),
  fs.writeFile(
    path.join(outDir, 'harness-environment.d.cts'),
    "export * from '../src/harness-environment'\n",
    'utf8'
  ),
  fs.writeFile(
    path.join(outDir, 'index.d.mts'),
    "export * from '../src/index.js'\n",
    'utf8'
  ),
  fs.writeFile(
    path.join(outDir, 'index.d.cts'),
    "export * from '../src/index'\n",
    'utf8'
  ),
])
