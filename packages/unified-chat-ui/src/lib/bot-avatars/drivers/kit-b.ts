import { O, $, anim, loop, type AvatarEl } from '../runtime'

export const msk = (id: string, inner: string) => `<mask id="${id}" maskUnits="userSpaceOnUse" x="-50" y="-50" width="200" height="200"><rect x="-50" y="-50" width="200" height="200" fill="#fff"/>${inner}</mask>`;
export const clip = (id: string, d: number) => `<clipPath id="${id}"><path d="${d}"/></clipPath>`;
export const ER = (k: number, d: number) => `<path class="b-e${k}" d="${d}" fill="#000" opacity="0"/>`;
export const CP = (u: number, k: number, full: string, o: readonly number[]) => `<g class="b-p${k}" opacity="0" style="${O(o)}"><path d="${full}" fill-rule="evenodd" clip-path="url(#b${u}c${k})"/></g>`;
export const ON = [{ opacity: 1 }, { opacity: 1 }];
// animate cut part k: copy transform + copy and eraser visible only while the animation runs
export const part = (el: AvatarEl, k: number, frames: Keyframe[], opts: KeyframeAnimationOptions, inf?: boolean) => { const f = inf ? loop : anim, p = $(el, '.b-p' + k); return [f(p, frames, opts), f(p, ON, opts), f($(el, '.b-e' + k), ON, opts)]; };
export const sh = (a: number, s: number, sy = 1) => `rotate(${a}deg) skewX(${s}deg) scale(1,${sy}) rotate(${-a}deg)`;
export const tr = (x: number, y: number) => `translate(${+x.toFixed(2)}px,${+y.toFixed(2)}px)`;
export const blink = [{ transform: 'scale(1,1)', easing: 'ease-in' }, { offset: .45, transform: 'scale(1,.08)', easing: 'ease-out' }, { transform: 'scale(1,1)' }];
export const kf = (pts: number[][], fn: (...v: number[]) => string) => pts.map(([o, ...v]) => ({ offset: o, transform: fn(...v) }));
