import { readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { defineConfig } from 'tsdown'

// `import url from './x.svg?url'` (Vite's asset import): copy the file to dist/assets and point at it
// with `new URL(..., import.meta.url)`, which host bundlers resolve as an asset.
const svgUrl = {
  name: 'svg-url',
  resolveId(source: string, importer?: string) {
    if (source.endsWith('.svg?url') && importer) return `${resolve(dirname(importer), source.slice(0, -4))}?url`
  },
  load(this: { emitFile(file: { type: 'asset'; fileName: string; source: Buffer }): string }, id: string) {
    if (!id.endsWith('.svg?url')) return
    const file = id.slice(0, -4)
    const fileName = `assets/${basename(file)}`
    this.emitFile({ type: 'asset', fileName, source: readFileSync(file) })
    return `export default new URL(${JSON.stringify(`./${fileName}`)}, import.meta.url).href`
  },
}

export default defineConfig({
  entry: ['src/index.ts', 'src/agent.ts', 'src/ui.ts', 'src/workspace.ts', 'src/transport.ts', 'src/team-message.ts'],
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  // Agent Protocol and runtime-contract types and code come from private workspace packages; bundle
  // them into the output so the published package has no @noop-build/* dependency.
  dts: { resolve: [/^@noop-build\//] },
  noExternal: [/^@noop-build\//],
  fixedExtension: false,
  plugins: [svgUrl],
  inputOptions: {
    // The sources' "use client" lines are for in-repo Next-style hosts; bundling drops them on purpose.
    onLog(level, log, handler) {
      if (log.code === 'MODULE_LEVEL_DIRECTIVE') return
      handler(level, log)
    },
  },
})
