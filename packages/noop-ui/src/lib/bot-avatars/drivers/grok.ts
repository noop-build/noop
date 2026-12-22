import { type Driver, SPR, sign, O, $, anim, loop } from '../runtime'

// Clip paths are per instance (suffix `u`) so several avatars can share a page.
const clip = (id: string, d: string, evenodd = false) => `<clipPath id="${id}"${evenodd ? ' clip-rule="evenodd"' : ''}><path d="${d}"${evenodd ? ' clip-rule="evenodd"' : ''}/></clipPath>`
// 8. Grok: the needle (path inside the ring's inner circle) pivots on the ring center; the ring stays put.
export const grok: Driver = {
  svg: (L, u) => `<defs>${clip(`grring-${u}`, L.ringClip, true)}${clip(`grneedle-${u}`, L.needleClip)}</defs><path d="${L.d}" clip-path="url(#grring-${u})"/><g class="gr-needle" style="${O(L.C)}"><path d="${L.d}" clip-path="url(#grneedle-${u})"/></g>`,
  beats: {
    swing: (el) => { const s = sign(); return [anim($(el, '.gr-needle'), [{ transform: 'rotate(0deg)', easing: 'cubic-bezier(.3,0,.2,1)' }, { offset: .28, transform: `rotate(${s * 16}deg)`, easing: SPR }, { transform: 'rotate(0deg)' }], { duration: 1700 })]; },
  },
  idle: () => ['swing'],
  run: (el) => [loop($(el, '.gr-needle'), [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 1600 })],
  hover: (el) => [anim($(el, '.gr-needle'), [{ transform: 'rotate(0deg)', easing: SPR }, { offset: .45, transform: 'rotate(180deg)' }, { offset: .55, transform: 'rotate(180deg)', easing: SPR }, { transform: 'rotate(360deg)' }], { duration: 2200 })],
};
