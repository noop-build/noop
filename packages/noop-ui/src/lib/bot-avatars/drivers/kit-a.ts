import { SPR, EOUT, $, anim, loop, type Geo, type AvatarEl } from '../runtime'

// Group A drivers (inlined into drivers-a.gen.js inside an IIFE; runtime.js consts are in scope).
export const tr = (x: number, y: number) => `translate(${(+x).toFixed(2)}px,${(+y).toFixed(2)}px)`, T0 = tr(0, 0);
export const SINE = 'cubic-bezier(.37,0,.63,1)';
export const span = (list: Animation[]) => Math.max(1, ...list.map((a: Geo) => { const t = a.effect.getComputedTiming().endTime; return isFinite(t) ? t : 0; }));
// Parts cut from one path (clip bands, quadrants) replace the exact official path only while they move.
export const H = (el: AvatarEl, list: Animation[]) => { const o = { duration: span(list) }; return [...list, anim($(el, '.ga-base'), [{ opacity: 0 }, { opacity: 0 }], o), anim($(el, '.ga-parts'), [{ opacity: 1 }, { opacity: 1 }], o)]; };
export const HL = (el: AvatarEl, list: Animation[]) => [...list, loop($(el, '.ga-base'), [{ opacity: 0 }, { opacity: 0 }], { duration: 1000 }), loop($(el, '.ga-parts'), [{ opacity: 1 }, { opacity: 1 }], { duration: 1000 })];
// go to `to`, then settle home with `back`
export const kick = (to: string, at = .28, e1 = EOUT, back = SPR, from = T0) => [{ offset: 0, transform: from, easing: e1 }, { offset: at, transform: to, easing: back }, { offset: 1, transform: from }];
export const wave = (vals: number[], f: (v: number) => string) => vals.map((v: Geo, i: number) => ({ offset: i / (vals.length - 1), transform: f(v), easing: SINE }));
export const ef = 'fill-rule="evenodd"';
