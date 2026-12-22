// The standalone document cannot lazy-load Shiki chunks from a server. Bundle common
// grammars with the two chat themes and let the shared code block render other languages as text.
import { createBundledHighlighter } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

const grammars = {
  javascript: () => import('shiki/langs/javascript.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  diff: () => import('shiki/langs/diff.mjs')
}
const aliases = {
  javascript: ['js'],
  typescript: ['ts'],
  python: ['py'],
  shellscript: ['sh', 'bash', 'shell']
}
export const bundledLanguagesInfo = Object.keys(grammars).map((id) => ({
  id,
  aliases: aliases[id]
}))
export const bundledLanguages = { ...grammars }
for (const [id, names] of Object.entries(aliases)) {
  for (const name of names) bundledLanguages[name] = grammars[id]
}
export const createHighlighter = createBundledHighlighter({
  langs: bundledLanguages,
  themes: {
    'github-light': () => import('shiki/themes/github-light.mjs'),
    'github-dark': () => import('shiki/themes/github-dark.mjs')
  },
  engine: () => createJavaScriptRegexEngine()
})
