// Builds the mobile app's chat WebView: one HTML document with the workspace, its CSS and a
// bundled Shiki, written as a TypeScript module.
// Usage: node scripts/build-mobile.mjs [output]  (default: apps/mobile/src/session/unified-chat.generated.ts)
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'

const root = path.resolve(import.meta.dirname, '..')
const output = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(root, '../../apps/mobile/src/session/unified-chat.generated.ts')
const result = await build({
  root,
  configFile: false,
  plugins: [tailwindcss()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  resolve: {
    alias: [{ find: /^shiki$/, replacement: path.join(root, 'src/mobile/highlighter.mjs') }]
  },
  build: {
    write: false,
    target: 'es2022',
    lib: {
      entry: path.join(root, 'src/mobile/embedded-chat.tsx'),
      formats: ['iife'],
      name: 'NoopChat'
    },
    rolldownOptions: { output: { codeSplitting: false } }
  }
})
const files = (Array.isArray(result) ? result[0] : result).output
const js = files.find((file) => file.type === 'chunk').code
const css = files.find((file) => file.fileName.endsWith('.css')).source
const html = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:">
<style>${css}</style></head><body><div id="root"></div><script>${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>`
await writeFile(output, `export const unifiedChatHtml = ${JSON.stringify(html)}\n`)
console.log('Built mobile chat:', output, Buffer.byteLength(html), 'bytes')
