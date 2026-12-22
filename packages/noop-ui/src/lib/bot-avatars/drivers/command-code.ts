import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { LOGOS } from '../geometry'
import { tr, H, HL, kick, ef, T0 } from './kit-a'

// 10. Command Code: the ⌘ key. It presses like a keycap; its four lobes pop out in a clockwise chase while working.
const qT = (q: Geo, k: number) => tr(q.s[0] * k, q.s[1] * k);
export const commandCode: Driver = {
  name: "Command Code", palette: 'indigo',
  svg: (L, u) => `<defs>${L.q.map((q: Geo, i: number) => `<clipPath id="cc${i}-${u}"><path d="${q.clip}"/></clipPath>`).join('')}</defs>
    <g class="cc-all" style="${O(L.C)}"><g class="ga-base"><path d="${L.d}" ${ef}/></g>
    <g class="ga-parts" opacity="0">${L.q.map((q: Geo, i: number) => `<g class="cc-q"><path d="${L.d}" ${ef} clip-path="url(#cc${i}-${u})"/></g>`).join('')}</g></g>`,
  beats: {
    press: (el) => [anim($(el, '.cc-all'), kick('scale(.86)', .18, 'cubic-bezier(.3,0,.6,1)', SPR_BOUNCE, 'scale(1)'), { duration: 1000 })],
    pop: (el) => { const i = (Math.random() * 4) | 0, q = LOGOS['command-code'].q[i]; return H(el, [anim($$(el, '.cc-q')[i], kick(qT(q, 1.6), .25, EOUT, SPR), { duration: 1000 })]); },
    bloom: (el) => H(el, $$(el, '.cc-q').map((n, i) => anim(n, [{ offset: 0, transform: T0, easing: EIO }, { offset: .45, transform: qT(LOGOS['command-code'].q[i], 1.2) }, { offset: 1, transform: T0 }], { duration: 1400, easing: 'linear' }))),
  },
  idle: () => weighted([[4, ['press']], [3, ['pop']], [2, ['bloom']]]),
  run: (el) => { const P = 1600, Q = LOGOS['command-code'].q; return HL(el, $$(el, '.cc-q').map((n, i) => loop(n, [{ offset: 0, transform: T0, easing: EOUT }, { offset: .16, transform: qT(Q[i], 1.8), easing: EIO }, { offset: .45, transform: T0 }, { offset: 1, transform: T0 }], { duration: P, delay: i * P / 4 - P }))); },
  hover: (el) => { const Q = LOGOS['command-code'].q; return H(el, [anim($(el, '.cc-all'), [{ offset: 0, transform: 'scale(1)', easing: 'ease-in' }, { offset: .15, transform: 'scale(.9)', easing: SPR }, { offset: 1, transform: 'scale(1)' }], { duration: 1100 }),
    ...$$(el, '.cc-q').map((n, i) => anim(n, [{ offset: 0, transform: T0 }, { offset: .15, transform: T0, easing: EOUT }, { offset: .38, transform: qT(Q[i], 2.6), easing: SPR }, { offset: 1, transform: T0 }], { duration: 1200 }))]); },
};
