import { type Driver, SPR, EOUT, FLOW, O, $, anim, loop, weighted } from '../runtime'

// Clip paths are per instance (suffix `u`) so several avatars can share a page.
const clip = (id: string, d: string, evenodd = false) => `<clipPath id="${id}"${evenodd ? ' clip-rule="evenodd"' : ''}><path d="${d}"${evenodd ? ' clip-rule="evenodd"' : ''}/></clipPath>`
// 5. Cursor: the cube re-orients in 120deg spring steps (3 steps = back to the official pose); sheen across the faces.
const ticks = (n: number, hold: number) => { const f = [], seg = 1 / n; for (let i = 0; i < n; i++) { f.push({ offset: i * seg, transform: `rotate(${i * 120}deg)`, easing: SPR }); f.push({ offset: i * seg + seg * (1 - hold), transform: `rotate(${(i + 1) * 120}deg)` }); } f.push({ offset: 1, transform: `rotate(${n * 120}deg)` }); return f; };
export const cursor: Driver = {
  svg: (L, u) => `<defs>${clip(`cuhex-${u}`, L.hex)}</defs><g class="cu-tilt" style="${O(L.C)}"><g class="cu-turn" style="${O(L.C)}"><path d="${L.d}"/>
    <g clip-path="url(#cuhex-${u})"><path class="cu-sheen" d="M8 10h10l-12 80h-10z" fill="#fff" opacity="0"/></g></g></g>`,
  beats: {
    tick: (el) => [anim($(el, '.cu-turn'), ticks(3, .35), { duration: 2400 })],
    sheen: (el) => [anim($(el, '.cu-sheen'), [{ opacity: .45, transform: 'translate(0px,0)' }, { opacity: .45, transform: 'translate(96px,0)' }], { duration: 1300, easing: 'cubic-bezier(.4,0,.25,1)' })],
  },
  idle: () => weighted([[4, ['tick']], [5, ['sheen']]]),
  run: (el) => [loop($(el, '.cu-turn'), [0, 120, 240, 360].map((a) => ({ transform: `rotate(${a}deg)`, easing: FLOW })), { duration: 2400 })],
  hover: (el, side = 1) => [anim($(el, '.cu-tilt'), [{ transform: 'translate(0px,0) skewY(0deg) scale(1,1)', easing: EOUT }, { offset: .3, transform: `translate(${side * 2.5}px,0) skewY(${side * -9}deg) scale(.93,1)`, easing: SPR }, { transform: 'translate(0px,0) skewY(0deg) scale(1,1)' }], { duration: 1200 })],
};
