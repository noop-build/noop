// Writes the `LocalAgentIcon` marks drawn inline in TS (not shipped as files) as standalone SVGs for
// the native UI: packages/noop-ui/native/assets/agent-icons/<harness>.svg. CSS variables take their light
// theme values; a mark that is only `currentColor` stays a mask the native UI tints.
// Run from the repo root: apps/desktop/node_modules/.bin/tsx apps/native/scripts/gen-agent-icons.mts
import { writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'

// The `?url` imports of the shipped icon files (Vite) load as empty strings; this script only
// renders the inline marks.
registerHooks({
  load(url, context, next) {
    if (/\.svg(\?.*)?$/.test(url)) return { format: 'module', source: 'export default ""', shortCircuit: true }
    return next(url, context)
  },
})

// React resolves from the chat UI package (this script lives outside the workspace).
const require = createRequire(new URL('../../../packages/noop-ui/package.json', import.meta.url))
const { createElement } = require('react') as typeof import('react')
const { renderToStaticMarkup } = require('react-dom/server') as typeof import('react-dom/server')
// tsx compiles JSX with the classic runtime, which reads a global `React`.
Object.assign(globalThis, { React: require('react') })
const { LocalAgentIcon } = await import('../../../packages/noop-ui/src/components/LocalAgentIcon.tsx')

const IDS = ['opencode', 'pi', 'omp', 'hermes', 'gemini', 'droid', 'kilo', 'aider', 'copilot', 'grok', 'goose', 'amp']
const VARS: Record<string, string> = {
  '--chat-bg-raised': '#ffffff',
  '--chat-bg-hover': '#f2f2f3',
  '--chat-line': '#e9e9e9',
  '--chat-fg': '#212327',
  '--chat-warning': '#8f5c0c',
  '--ucu-icon-opencode-fg': '#211e1e',
}
const out = new URL('../../../packages/noop-ui/native/assets/agent-icons/', import.meta.url)
const tinted: string[] = []
for (const id of IDS) {
  const html = renderToStaticMarkup(createElement(LocalAgentIcon, { agentId: id as never, size: 32 }))
  let svg = html.slice(html.indexOf('<svg'), html.lastIndexOf('</svg>') + 6)
  svg = svg.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
    if (!VARS[name]) throw new Error(`${id}: no value for ${name}`)
    return VARS[name]
  })
  // OpenCode's well is coloured by a class in TS.
  svg = svg.replace(/class="opencode-well"/g, 'fill="#cfcecd"')
  if (!svg.includes('xmlns=')) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
  const onlyCurrent = !/#[0-9a-f]{3,8}\b/i.test(svg.replace(/xmlns="[^"]*"/, ''))
  if (onlyCurrent) tinted.push(id)
  else svg = svg.replace(/currentColor/g, id === 'opencode' ? VARS['--ucu-icon-opencode-fg']! : VARS['--chat-fg']!)
  writeFileSync(new URL(`${id}.svg`, out), `${svg}\n`)
}
console.log(`tinted: ${tinted.join(' ')}`)
console.log(`colour: ${IDS.filter((id) => !tinted.includes(id)).join(' ')}`)
