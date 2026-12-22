// One scheduler for every logo avatar on the page. Each time an avatar starts running it picks one of
// its two running styles at random: its dedicated loops, or its beats played back to back. An idle
// avatar is still (hover reaction aside), so motion always means the bot is working.
// A single 100ms interval walks the registered avatars and only compares timestamps and set sizes,
// so a tick never reads layout. Everything pauses while the document is hidden; reduced motion keeps
// the marks static.
import { BOT_AVATAR_PALETTES, type BotAvatarPalette } from '../../bot-avatar'
import { DRIVERS } from './drivers'
import { LOGOS } from './geometry'

export type AvatarMode = 'idle' | 'running'

interface AvatarState {
  /** Running style for this run; null while idle. */
  style: 'loops' | 'beats' | null
  loops: Animation[]
  /** One-shot animations in flight: beats, run beats, hover. */
  active: Set<Animation>
  /** When the next stepwise run beat is due (drivers with `runBeat`). */
  next: number
}

const AVS = new Map<HTMLElement, AvatarState>()
let uid = 0
let ticker: ReturnType<typeof setInterval> | null = null
let listening = false
const reduced = () => REDUCED!.matches
let REDUCED: MediaQueryList | null = null

export function hasAvatarDriver(id: string) {
  return Object.hasOwn(DRIVERS, id) && Object.hasOwn(LOGOS, id)
}

/** Inner markup of an avatar root (`.av`): the palette tile, the mark, and the ring. Ids are unique per call. */
export function avatarMarkup(id: string, palette: BotAvatarPalette, size: number) {
  const [, ink] = BOT_AVATAR_PALETTES[palette]
  const u = ++uid
  return `<svg viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true"><rect x="4" y="4" width="92" height="92" rx="30" fill="${ink}"/><g class="av-mark" fill="currentColor" style="color:#fff">${DRIVERS[id].svg(LOGOS[id], u)}</g></svg><i class="av-ring"></i>`
}

function track(list: Animation[], st: AvatarState) {
  for (const a of list) {
    st.active.add(a)
    const done = () => st.active.delete(a)
    a.finished.then(done, done)
  }
}

function driverOf(el: HTMLElement) {
  return DRIVERS[el.dataset.id!]
}

function startLoops(el: HTMLElement, st: AvatarState) {
  const run = driverOf(el).run
  if (st.style === 'loops' && run && !st.loops.length) st.loops = run(el)
}

function stopLoops(st: AvatarState) {
  st.loops.forEach((a) => a.cancel())
  st.loops = []
}

function cancelAll(st: AvatarState) {
  stopLoops(st)
  st.active.forEach((a) => a.cancel())
}

function hover(el: HTMLElement, side: number) {
  const st = AVS.get(el)
  // A running avatar is already moving the same parts.
  if (!st || st.style || reduced()) return
  track(driverOf(el).hover(el, side), st)
}

function tick() {
  if (document.hidden || reduced()) return
  const t = performance.now()
  for (const [el, st] of AVS) {
    const d = driverOf(el)
    if (st.style === 'beats') {
      if (!st.active.size) for (const name of d.idle(el)) track(d.beats[name](el), st)
    } else if (st.style === 'loops' && d.runBeat && t >= st.next) {
      track(d.runBeat(el), st)
      st.next = t + d.runEvery!
    }
  }
}

function listen() {
  listening = true
  REDUCED = matchMedia('(prefers-reduced-motion: reduce)')
  document.addEventListener('visibilitychange', () => {
    for (const [, st] of AVS) {
      for (const a of [...st.loops, ...st.active]) {
        if (document.hidden) a.pause()
        else a.play()
      }
    }
  })
  REDUCED.addEventListener('change', () => {
    for (const [el, st] of AVS) {
      cancelAll(st)
      if (!reduced()) startLoops(el, st)
    }
  })
  // Hover reaction when the pointer enters an avatar's host row. One rect read per pointer entry.
  document.addEventListener('pointerover', (e) => {
    const host = (e.target as Element | null)?.closest?.('[data-av-host]')
    if (!host || host.contains(e.relatedTarget as Node | null)) return
    const el = host.querySelector<HTMLElement>('.av[data-id]')
    if (!el) return
    const r = el.getBoundingClientRect()
    hover(el, e.clientX < r.left + r.width / 2 ? -1 : 1)
  })
}

/** Start animating an avatar root whose markup came from `avatarMarkup`. */
export function registerAvatar(el: HTMLElement) {
  if (!listening) listen()
  AVS.set(el, { style: null, loops: [], active: new Set(), next: 0 })
  if (!ticker) ticker = setInterval(tick, 100)
}

export function unregisterAvatar(el: HTMLElement) {
  const st = AVS.get(el)
  if (!st) return
  cancelAll(st)
  AVS.delete(el)
  if (!AVS.size && ticker) {
    clearInterval(ticker)
    ticker = null
  }
}

export function setAvatarMode(el: HTMLElement, mode: AvatarMode) {
  el.dataset.mode = mode
  const st = AVS.get(el)
  if (!st || (st.style !== null) === (mode === 'running')) return
  if (mode === 'running') {
    st.style = Math.random() < 0.5 ? 'loops' : 'beats'
    st.next = 0
    if (!reduced()) startLoops(el, st)
  } else {
    // Loops stop at once; a beat already playing finishes on its own.
    st.style = null
    stopLoops(st)
  }
}
