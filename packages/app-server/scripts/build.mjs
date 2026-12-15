#!/usr/bin/env node

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)
const outputDirectory = path.join(packageRoot, 'dist')
const entries = [
  { name: 'index', source: 'index.ts' },
]

await fs.rm(outputDirectory, { recursive: true, force: true })
await fs.mkdir(outputDirectory, { recursive: true })

await Promise.all(
  entries.map((entry) =>
    build({
      absWorkingDir: packageRoot,
      entryPoints: [path.join(packageRoot, 'src', entry.source)],
      outfile: path.join(outputDirectory, `${entry.name}.mjs`),
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'esm',
      banner: {
        js: [
          '#!/usr/bin/env node',
          'import { createRequire as __noopCreateRequire } from "node:module";',
          'var require = __noopCreateRequire(import.meta.url);',
        ].join('\n'),
      },
      sourcemap: true,
    })
  )
)
