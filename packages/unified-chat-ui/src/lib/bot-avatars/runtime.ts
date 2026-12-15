// Shared vocabulary for the logo avatar drivers: spring easings and Web Animation helpers.
// Every motion is a Web Animation on transform/opacity of a decomposed part of the official mark.

/** A geometry value (plain JSON from the generated data); each driver knows the shape of its own mark. */
export type Geo = any
/** Tile-space geometry of one mark; each driver reads the fields its own mark has. */
export type LogoGeometry = Record<string, Geo>

export type Anims = Animation[]

/** The avatar root (`.av`). Drivers query their own parts inside it. */
export type AvatarEl = HTMLElement

export interface Driver {
  name?: string
  palette?: string
  /** Mark markup in tile space; `u` makes clip/mask ids unique per avatar instance. */
  svg: (L: LogoGeometry, u: number) => string
  beats: Record<string, (el: AvatarEl) => Anims>
  /** Names of the beats to play next while running. */
  idle: (el: AvatarEl) => string[]
  /** Infinite loops while running. */
  run?: (el: AvatarEl) => Anims
  /** Stepwise running: one beat every `runEvery` ms instead of loops. */
  runBeat?: (el: AvatarEl) => Anims
  runEvery?: number
  hover: (el: AvatarEl, side?: number) => Anims
}

// Damped spring sampled into CSS linear(); progress overshoots 1 and settles there.
export function spring(stiffness: number, damping: number) {
  const w0 = Math.sqrt(stiffness)
  const z = damping / (2 * w0)
  const wd = w0 * Math.sqrt(1 - z * z)
  const T = Math.min(3, -Math.log(0.002) / (z * w0))
  const pts: number[] = []
  for (let i = 0; i <= 40; i++) {
    const t = (i / 40) * T
    pts.push(+(1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t))).toFixed(4))
  }
  pts[40] = 1
  return `linear(${pts.join(',')})`
}
export const SPR = spring(170, 13) // lively settle, one visible overshoot
export const SPR_SOFT = spring(120, 16) // gentle settle
export const SPR_BOUNCE = spring(220, 10)
export const EIO = 'cubic-bezier(.45,0,.25,1)'
export const EOUT = 'cubic-bezier(.2,.7,.25,1)'
// Slow-fast-slow without ever stopping: chained segments read as one continuous, pulsing motion.
export const FLOW = 'cubic-bezier(.6,.2,.4,.8)'
export const STEP = 'step-end'

export const rnd = (a: number, b: number) => a + Math.random() * (b - a)
export const pick = <T>(arr: readonly T[]): T => arr[(Math.random() * arr.length) | 0]
export const sign = () => (Math.random() < 0.5 ? -1 : 1)
export const O = ([x, y]: readonly number[]) => `transform-origin:${x}px ${y}px`
export const $ = (el: ParentNode, s: string) => el.querySelector(s) as SVGElement
export const $$ = (el: ParentNode, s: string) => [...el.querySelectorAll<SVGElement>(s)]
export const anim = (node: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) =>
  node.animate(frames, { fill: 'none', ...opts })
export const loop = (node: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) =>
  anim(node, frames, { iterations: Infinity, ...opts })
export function weighted<T>(list: ReadonlyArray<readonly [number, T]>): T {
  let r = Math.random() * list.reduce((s, x) => s + x[0], 0)
  for (const [w, f] of list) if ((r -= w) <= 0) return f
  return list[0][1]
}

/** Eye blink (Copilot, Kimi). */
export const blinkF: Keyframe[] = [
  { transform: 'scale(1,1)', easing: 'ease-in' },
  { offset: 0.45, transform: 'scale(1,.1)', easing: 'ease-out' },
  { transform: 'scale(1,1)' },
]
