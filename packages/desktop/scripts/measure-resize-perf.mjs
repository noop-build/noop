#!/usr/bin/env node
// Scripted window-resize perf probe for the Noop desktop renderer.
//
// Usage (against a running dev instance, from packages/desktop):
//   pnpm run build:main && node scripts/dev.mjs --remote-debugging-port=9339 --inspect=9239
//   pnpm perf:resize            # budget: p95 frame <= 25ms, long tasks <= 400ms
//   node scripts/measure-resize-perf.mjs --renderer-port 9339 --main-port 9239 \
//     [--duration 4000] [--max-p95-frame-ms 25] [--max-long-task-ms 400] [--json out.json]
//
// The window is floated (always-on-top, without focus) for the run because
// occluded windows stop producing frames, and App Nap is blocked so the driver
// timers are not throttled. Use a thread with real content and the right
// sidebar open for a representative number.
//
// It drives real native BrowserWindow.setBounds() calls from the main process
// (through the Node inspector) while recording rAF frame intervals, long tasks,
// long animation frames and Chromium layout/style/script counters inside the
// renderer. Exits non-zero when a threshold is exceeded so it can gate changes.

const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) {
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1])
}
const rendererPort = Number(args.get('renderer-port') ?? 9339)
const mainPort = Number(args.get('main-port') ?? 9239)
const durationMs = Number(args.get('duration') ?? 4000)
const maxP95 = args.has('max-p95-frame-ms') ? Number(args.get('max-p95-frame-ms')) : null
const maxLongTaskMs = args.has('max-long-task-ms') ? Number(args.get('max-long-task-ms')) : null
const jsonOut = args.get('json')

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    let nextId = 1
    const pending = new Map()
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data))
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) rej(new Error(JSON.stringify(msg.error)))
        else res(msg.result)
      }
    }
    ws.onerror = reject
    ws.onopen = () =>
      resolve({
        send(method, params = {}) {
          const id = nextId++
          ws.send(JSON.stringify({ id, method, params }))
          return new Promise((res, rej) => pending.set(id, { res, rej }))
        },
        close: () => ws.close(),
      })
  })
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (result.exceptionDetails) {
    throw new Error(JSON.stringify(result.exceptionDetails))
  }
  return result.result.value
}

const targets = await (await fetch(`http://127.0.0.1:${rendererPort}/json/list`)).json()
const page = targets.find(
  (t) => t.type === 'page' && !t.url.startsWith('devtools://') && /127\.0\.0\.1|noop-desktop:|localhost/.test(t.url)
)
if (!page) throw new Error(`No renderer page target on :${rendererPort}`)
const mainTargets = await (await fetch(`http://127.0.0.1:${mainPort}/json/list`)).json()
const renderer = await connect(page.webSocketDebuggerUrl)
const main = await connect(mainTargets[0].webSocketDebuggerUrl)

await renderer.send('Performance.enable')
const metric = async () =>
  Object.fromEntries((await renderer.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))

const before = await metric()
await evaluate(
  renderer,
  `(() => {
    const s = (window.__resizeProbe = { frames: [], longTasks: [], loaf: [], resizeEvents: 0, running: true })
    let last = performance.now()
    const tick = (t) => { s.frames.push(t - last); last = t; if (s.running) requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    window.addEventListener('resize', () => { s.resizeEvents++ })
    try { new PerformanceObserver((l) => l.getEntries().forEach((e) => s.longTasks.push(e.duration))).observe({ type: 'longtask', buffered: false }) } catch {}
    try { new PerformanceObserver((l) => l.getEntries().forEach((e) => s.loaf.push(e.blockingDuration ?? 0))).observe({ type: 'long-animation-frame', buffered: false }) } catch {}
    return true
  })()`
)

const steps = await evaluate(
  main,
  `new Promise((resolve) => {
    const { BrowserWindow, powerSaveBlocker } = process.mainModule.require('electron')
    // Keep macOS App Nap from throttling the driver timers while the window is in the background.
    const blocker = powerSaveBlocker.start('prevent-app-suspension')
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible()) ?? BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) win.unmaximize()
    if (win.isFullScreen()) win.setFullScreen(false)
    // Occluded windows stop producing frames, so float the window (without stealing focus) for the run.
    const wasOnTop = win.isAlwaysOnTop()
    win.setAlwaysOnTop(true, 'floating')
    win.showInactive()
    const start = win.getBounds()
    const t0 = Date.now()
    let step = 0
    const timer = setInterval(() => {
      const phase = (step++ % 60) / 60
      const tri = phase < 0.5 ? phase * 2 : 2 - phase * 2
      win.setBounds({ x: start.x, y: start.y, width: Math.round(1000 + tri * 600), height: Math.round(700 + tri * 200) })
      if (Date.now() - t0 > ${durationMs}) { clearInterval(timer); win.setBounds(start); powerSaveBlocker.stop(blocker); win.setAlwaysOnTop(wasOnTop); resolve(step) }
    }, 16)
  })`
)
await new Promise((r) => setTimeout(r, 300))
const probe = await evaluate(
  renderer,
  `(() => { const s = window.__resizeProbe; s.running = false; return { frames: s.frames.slice(1), longTasks: s.longTasks, loaf: s.loaf, resizeEvents: s.resizeEvents } })()`
)
const after = await metric()
renderer.close()
main.close()

const sorted = [...probe.frames].sort((a, b) => a - b)
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0
const sum = (xs) => xs.reduce((a, b) => a + b, 0)
const delta = (k) => +(after[k] - before[k]).toFixed(3)
const report = {
  durationMs,
  frames: sorted.length,
  fps: +(sorted.length / (sum(probe.frames) / 1000)).toFixed(1),
  frameMs: { p50: +pct(0.5).toFixed(1), p95: +pct(0.95).toFixed(1), max: +pct(1).toFixed(1) },
  framesOver33ms: probe.frames.filter((f) => f > 33.4).length,
  resizeSteps: steps,
  resizeEvents: probe.resizeEvents,
  longTasks: { count: probe.longTasks.length, totalMs: Math.round(sum(probe.longTasks)) },
  loafBlockingMs: Math.round(sum(probe.loaf)),
  chromium: {
    scriptDurationS: delta('ScriptDuration'),
    layoutDurationS: delta('LayoutDuration'),
    recalcStyleDurationS: delta('RecalcStyleDuration'),
    taskDurationS: delta('TaskDuration'),
    layoutCount: delta('LayoutCount'),
    recalcStyleCount: delta('RecalcStyleCount'),
  },
}
console.log(JSON.stringify(report, null, 2))
if (jsonOut) (await import('node:fs')).writeFileSync(jsonOut, JSON.stringify(report, null, 2))

const failures = []
if (maxP95 !== null && report.frameMs.p95 > maxP95) failures.push(`p95 frame ${report.frameMs.p95}ms > ${maxP95}ms`)
if (maxLongTaskMs !== null && report.longTasks.totalMs > maxLongTaskMs) failures.push(`long tasks ${report.longTasks.totalMs}ms > ${maxLongTaskMs}ms`)
if (failures.length) {
  console.error(`Resize perf budget exceeded: ${failures.join('; ')}`)
  process.exit(1)
}
