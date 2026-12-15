import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

// Static resize-performance guard. See AGENTS.md "Resize performance".
//
// Window resizing used to lag because every `resize` event re-rendered the
// whole app shell and a ResizeObserver-driven toolbar re-measured (with forced
// layouts) on every render. These rules keep that from creeping back:
//   1. The renderer has exactly one window `resize` listener, the rAF-coalesced
//      one in hooks/useViewportDerivedValue.ts. Everything else subscribes via
//      useViewportDerivedValue.
//   2. Every ResizeObserver must carry a `resize-perf:` comment (within the 6
//      lines above it) explaining why its callback is cheap per frame (ref
//      write, no-op setState guard, or frame-throttled work).

const desktopSrc = path.resolve(__dirname, '..')
const roots = [
  path.join(desktopSrc, 'renderer'),
  path.resolve(desktopSrc, '../../unified-chat-ui/src'),
]
const allowedWindowResizeListener = path.join(
  desktopSrc,
  'renderer/hooks/useViewportDerivedValue.ts'
)

function sourceFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...sourceFiles(full))
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) files.push(full)
  }
  return files
}

const files = roots.flatMap(sourceFiles)

test('resize guard scans the renderer and unified-chat-ui sources', () => {
  assert.ok(files.length > 20, `expected renderer sources, found ${files.length}`)
  assert.ok(files.includes(allowedWindowResizeListener))
})

test('only useViewportDerivedValue listens to window resize events', () => {
  const offenders = files.filter(
    (file) =>
      file !== allowedWindowResizeListener &&
      /addEventListener\(\s*['"]resize['"]/.test(readFileSync(file, 'utf8'))
  )
  assert.deepEqual(
    offenders.map((file) => path.relative(desktopSrc, file)),
    [],
    'Use useViewportDerivedValue (rAF-coalesced, re-renders only on real layout changes) instead of a raw window resize listener.'
  )
})

test('every ResizeObserver documents why it is cheap per frame', () => {
  const offenders: string[] = []
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, index) => {
      if (!/new ResizeObserver\(/.test(line)) return
      const context = lines.slice(Math.max(0, index - 6), index + 1).join('\n')
      if (!/resize-perf:/.test(context)) {
        offenders.push(`${path.relative(desktopSrc, file)}:${index + 1}`)
      }
    })
  }
  assert.deepEqual(
    offenders,
    [],
    'Add a `resize-perf:` comment explaining why this observer does no per-frame React re-render or layout thrash.'
  )
})
