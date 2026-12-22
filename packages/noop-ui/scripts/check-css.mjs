// Checks dist/styles.css stays inside its scope: every class selector is `ucu:`/`ucu-` (or a listed hook), :root
// declares only --chat-* / --ucu-* properties, and every element selector is anchored by a ucu class.
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..')
// lightningcss comes with the Tailwind CLI (through @tailwindcss/node).
const cli = createRequire(join(realpathSync(join(pkg, 'node_modules/@tailwindcss/cli')), 'package.json'))
const node = createRequire(cli.resolve('@tailwindcss/node'))
const { transform } = node('lightningcss')

const file = join(pkg, 'dist/styles.css')
const problems = []

// Plain selector text per rule, with @layer/@media/@supports unwrapped.
const rules = []
transform({
  filename: file,
  code: readFileSync(file),
  visitor: {
    Rule: {
      style(rule) {
        rules.push(rule.value)
      },
    },
  },
})

const selectorText = (components) =>
  components
    .map((c) => {
      switch (c.type) {
        case 'class':
          return `.${c.name}`
        case 'type':
          return c.name
        case 'universal':
          return '*'
        case 'combinator':
          return ` ${c.value} `
        case 'pseudo-class':
          return `:${c.kind}`
        case 'pseudo-element':
          return `::${c.kind}`
        case 'attribute':
          return `[${c.name}]`
        case 'nesting':
          return '&'
        default:
          return `<${c.type}>`
      }
    })
    .join('')

// Walk a selector, collecting classes and element names, including those inside :is/:where/:not.
function walk(components, out) {
  for (const c of components) {
    if (c.type === 'class') out.classes.push(c.name)
    if (c.type === 'type') out.types.push(c.name)
    if (c.type === 'pseudo-class' && Array.isArray(c.selectors)) {
      for (const s of c.selectors) walk(s, out)
    }
    if (c.type === 'pseudo-class' && c.kind === 'root') out.root = true
  }
}

// Plain hook classes the package styles on purpose: the bot avatars and the Electron drag regions.
const HOOKS = new Set(['av', 'av-ring', 'app-drag', 'app-no-drag'])
const isOurs = (name) => name.startsWith('ucu:') || name.startsWith('ucu-') || HOOKS.has(name)
for (const rule of rules) {
  const decls = (rule.declarations?.declarations ?? []).concat(rule.declarations?.importantDeclarations ?? [])
  const names = decls.map((d) => (d.property === 'custom' ? d.value.name : d.property))
  for (const selector of rule.selectors) {
    const found = { classes: [], types: [], root: false }
    walk(selector, found)
    const text = selectorText(selector)
    // A selector is scoped when a ucu: utility or a .ucu-root element anchors it; classes and
    // elements inside its arbitrary variants (e.g. [&_svg], group-[.is-user]) are relative to that.
    if (found.classes.some(isOurs)) continue
    // Tailwind's own --tw-* initial values (the @property fallback for older Safari/Firefox) are
    // inert plumbing, so they may sit on *, ::before, ::after.
    const tokenOnly = names.every(
      (n) => n.startsWith('--chat-') || n.startsWith('--ucu-') || n.startsWith('--tw-') || n === 'color-scheme'
    )
    if (found.classes.length || found.types.length) {
      problems.push(`unscoped selector: ${text} { ${names.join(', ')} }`)
    } else if (!tokenOnly) {
      // :root, :host, [data-theme] and friends may only carry tokens.
      problems.push(`${text} declares ${names.filter((n) => !n.startsWith('--chat-') && !n.startsWith('--ucu-')).join(', ')}`)
    }
  }
}

if (problems.length) {
  console.error(`dist/styles.css: ${problems.length} scope problems\n  ${[...new Set(problems)].join('\n  ')}`)
  process.exit(1)
}
console.log(`dist/styles.css: ${rules.length} rules, all scoped`)
