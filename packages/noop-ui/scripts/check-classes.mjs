// Checks that every Tailwind class in the sources carries the `ucu:` prefix.
// 1. Class contexts (className and *ClassName props, cn/clsx/cva arguments, *Class*/cls constants,
//    functions named *Class*): every token is `ucu:` prefixed or a known hook class.
// 2. Any other string literal whose tokens are all valid Tailwind utilities (unprefixed): reported,
//    since it is probably a class list outside a recognised context.
// Validity comes from the package's own stylesheet (src/styles/build.css).
// Usage: node scripts/check-classes.mjs
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

async function loadTools(pkg) {
  const req = createRequire(join(pkg, 'package.json'))
  const ts = req('typescript')
  const vite = createRequire(join(realpathSync(join(pkg, 'node_modules/@tailwindcss/vite')), 'package.json'))
  const node = await import(vite.resolve('@tailwindcss/node'))
  const cssPath = join(pkg, 'src/styles/build.css')
  const ds = await node.__unstable__loadDesignSystem(readFileSync(cssPath, 'utf8'), { base: dirname(cssPath) })
  const cache = new Map()
  const MARKERS = /^(group|peer)(\/[\w-]+)?$/
  const valid = (token) => {
    if (MARKERS.test(token)) return true
    if (cache.has(token)) return cache.get(token)
    const [css] = ds.candidatesToCss([`ucu:${token}`])
    const ok = !!css
    cache.set(token, ok)
    return ok
  }
  return { ts, valid }
}

const CLASS_NAME = /(class(es|name|names)?|^cls)$/i
const CLASS_FNS = new Set(['cn', 'clsx', 'cx', 'twMerge'])

// Calls visit(literalNode, rawStart, rawEnd, midTokenStart) for every string piece that holds classes.
function walkClassStrings(ts, sf, visit) {
  const lit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      visit(node, node.getStart(sf) + 1, node.end - 1, false)
      return true
    }
    if (ts.isTemplateExpression(node)) {
      visit(node.head, node.head.getStart(sf) + 1, node.head.end - 2, false)
      for (const span of node.templateSpans) {
        classExpr(span.expression, 'clsx')
        const l = span.literal
        const end = ts.isTemplateTail(l) ? l.end - 1 : l.end - 2
        visit(l, l.getStart(sf) + 1, end, true)
      }
      return true
    }
    return false
  }
  // mode 'clsx': object keys are classes; mode 'map': object values are classes.
  const classExpr = (node, mode) => {
    if (!node) return
    if (lit(node)) return
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression?.(node) || ts.isNonNullExpression(node)) return classExpr(node.expression, mode)
    if (ts.isConditionalExpression(node)) {
      classExpr(node.whenTrue, mode)
      classExpr(node.whenFalse, mode)
      return
    }
    if (ts.isBinaryExpression(node)) {
      const k = node.operatorToken.kind
      if (k === ts.SyntaxKind.AmpersandAmpersandToken) return classExpr(node.right, mode)
      if (k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken || k === ts.SyntaxKind.PlusToken) {
        classExpr(node.left, mode)
        classExpr(node.right, mode)
      }
      return
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const e of node.elements) classExpr(e, mode)
      return
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        if (!ts.isPropertyAssignment(p)) continue
        if (mode === 'clsx') {
          if (ts.isStringLiteral(p.name)) lit(p.name)
        } else {
          classExpr(p.initializer, mode)
        }
      }
      return
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return fnBody(node)
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && CLASS_FNS.has(node.expression.text)) {
      for (const a of node.arguments) classExpr(a, 'clsx')
    }
  }
  const fnBody = (fn) => {
    if (!fn.body) return
    if (!ts.isBlock(fn.body)) return classExpr(fn.body, 'map')
    const walkRet = (n) => {
      if (ts.isReturnStatement(n)) return classExpr(n.expression, 'map')
      if (ts.isFunctionLike(n)) return
      ts.forEachChild(n, walkRet)
    }
    walkRet(fn.body)
  }
  const nameText = (name) =>
    name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier?.(name)) ? name.text : null
  const visitNode = (node) => {
    if (ts.isJsxAttribute(node)) {
      const n = node.name.getText(sf)
      if (CLASS_NAME.test(n) && node.initializer) {
        if (ts.isJsxExpression(node.initializer)) classExpr(node.initializer.expression, 'clsx')
        else lit(node.initializer)
      }
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = node.expression.text
      if (CLASS_FNS.has(fn)) for (const a of node.arguments) classExpr(a, 'clsx')
      if (fn === 'cva') {
        classExpr(node.arguments[0], 'clsx')
        const cfg = node.arguments[1]
        if (cfg && ts.isObjectLiteralExpression(cfg)) {
          for (const p of cfg.properties) {
            if (!ts.isPropertyAssignment(p)) continue
            const key = nameText(p.name)
            if (key === 'variants' && ts.isObjectLiteralExpression(p.initializer)) {
              for (const v of p.initializer.properties) {
                if (ts.isPropertyAssignment(v)) classExpr(v.initializer, 'map')
              }
            }
            if (key === 'compoundVariants' && ts.isArrayLiteralExpression(p.initializer)) {
              for (const o of p.initializer.elements) {
                if (!ts.isObjectLiteralExpression(o)) continue
                for (const q of o.properties) {
                  if (ts.isPropertyAssignment(q) && ['class', 'className'].includes(nameText(q.name))) classExpr(q.initializer, 'clsx')
                }
              }
            }
          }
        }
      }
    } else if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) || ts.isPropertyDeclaration(node)) && node.initializer) {
      const n = nameText(node.name)
      if (n && CLASS_NAME.test(n)) classExpr(node.initializer, 'map')
    } else if (ts.isPropertyAssignment(node)) {
      const n = nameText(node.name)
      if (n && CLASS_NAME.test(n)) classExpr(node.initializer, 'map')
    } else if (ts.isFunctionDeclaration(node) && node.name && CLASS_NAME.test(node.name.text)) {
      fnBody(node)
    }
    ts.forEachChild(node, visitNode)
  }
  visitNode(sf)
}

function splitTokens(raw) {
  return raw.split(/(\s+)/)
}

// Plain class names the package uses on purpose (not Tailwind utilities).
const HOOKS = new Set([
  'ucu-root', // scope of the package's reset and base styles
  'av', // bot avatar (styles in build.css)
  'app-drag', // Electron window drag regions (styles in build.css)
  'app-no-drag',
  'is-user', // message role markers read by group-[.is-user] variants
  'is-assistant',
  'is-user:dark',
  'not-prose', // typography opt-out for hosts using @tailwindcss/typography
  'opencode-well', // SVG part selected by [&_svg_.opencode-well]
])

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..')
const files = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) files.push(path)
  }
}
walk(join(pkg, 'src'))
walk(join(pkg, '.storybook'))

const { ts, valid } = await loadTools(pkg)
const problems = []
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const rel = file.slice(pkg.length + 1)
  const line = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1
  const seen = new Set()
  walkClassStrings(ts, sf, (node, start, end, mid) => {
    seen.add(node.getStart(sf))
    const parts = splitTokens(text.slice(start, end))
    parts.forEach((token, i) => {
      if (!token || /^\s+$/.test(token) || (i === 0 && mid) || token.startsWith('ucu:') || HOOKS.has(token)) return
      problems.push(`${rel}:${line(start)} unprefixed class "${token}"`)
    })
  })
  const visit = (node) => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !seen.has(node.getStart(sf))) {
      const parent = node.parent
      const skip = ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent) || ts.isLiteralTypeNode(parent)
      const tokens = node.text.split(/\s+/).filter(Boolean)
      // CSS easing keywords (Web Animations in lib/bot-avatars) look like utilities.
      const easing = /^(ease|ease-in|ease-out|ease-in-out|linear)$/.test(node.text)
      if (!skip && !easing && tokens.length && tokens.every((t) => !t.startsWith('ucu:') && valid(t)) && tokens.some((t) => /[-:[/]/.test(t))) {
        problems.push(`${rel}:${line(node.getStart(sf))} class-like string outside a class context: "${node.text}"`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

if (problems.length) {
  console.error(`${problems.length} class problems\n  ${problems.join('\n  ')}`)
  process.exitCode = 1
} else {
  console.log(`${files.length} files: every Tailwind class carries the ucu: prefix`)
}
