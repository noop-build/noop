import { type Driver, SPR, EIO, EOUT, O, $, $$, anim, loop, weighted } from '../runtime'
import { LOGOS } from '../geometry'
import { msk, clip, ER, CP, part, sh, tr, blink, kf } from './kit-b'

// dsh (DeepSeek whale): the fluke wags along its stem, the eye blinks, the whale swims and spouts bubbles.
const dsTail = (s: number) => sh(LOGOS.dsh.tail.a, s);
export const dsh: Driver = {
  name: 'dsh', palette: 'indigo',
  svg: (L, u) => `<defs>${clip(`b${u}c0`, L.tail.clip)}${msk(`b${u}m`, `<path d="${L.belly}" fill="#000"/><path class="ds-eye" d="${L.eye}" fill="#000" style="${O(L.ec)}"/><path class="ds-eye" d="${L.pupil}" fill="#000" style="${O(L.ec)}"/>${ER(0, L.tail.erase)}`)}</defs>
    <g class="ds-swim" style="${O(L.C)}"><path d="${L.body}" mask="url(#b${u}m)"/>${CP(u, 0, L.d, L.tail.o)}</g>
    ${[0, 1, 2].map((i) => `<circle class="ds-b" cx="${L.spout[0]}" cy="${L.spout[1]}" r="${[2.2, 1.7, 1.2][i]}" opacity="0" style="${O(L.spout)}"/>`).join('')}`,
  beats: {
    wag: (el) => part(el, 0, kf([[0, 0], [.22, -15], [.5, 12], [.75, -5], [1, 0]], dsTail), { duration: 1400, easing: EIO }),
    blink: (el) => $$(el, '.ds-eye').map((e) => anim(e, blink, { duration: 240, iterations: Math.random() < .3 ? 2 : 1 })),
    spout: (el) => $$(el, '.ds-b').map((b, i) => anim(b, [{ opacity: 0, transform: tr(0, 0) + ' scale(.4)', easing: EOUT }, { offset: .15, opacity: 1, transform: tr(-.6, -2) + ' scale(1)' }, { opacity: 0, transform: tr(-2.4 + i, -11 + i * 1.5) + ' scale(.7)' }], { duration: 1100, delay: i * 180, easing: 'ease-out' })),
  },
  idle: () => weighted([[4, ['wag']], [3, ['blink']], [3, ['spout']]]),
  run: (el) => [
    loop($(el, '.ds-swim'), [{ transform: tr(0, 0) + ' rotate(0deg)' }, { offset: .5, transform: tr(0, -1.8) + ' rotate(-3deg)' }, { transform: tr(0, 0) + ' rotate(0deg)' }], { duration: 1800, easing: EIO }),
    ...part(el, 0, kf([[0, -11], [.5, 11], [1, -11]], dsTail), { duration: 900, easing: EIO }, true),
    ...$$(el, '.ds-b').map((b, i) => loop(b, [{ offset: 0, opacity: 0, transform: tr(0, 0) + ' scale(.4)', easing: EOUT }, { offset: .1, opacity: 1, transform: tr(-.6, -2) + ' scale(1)', easing: 'ease-out' }, { offset: .7, opacity: 0, transform: tr(-2.4 + i, -11 + i * 1.5) + ' scale(.7)' }, { offset: 1, opacity: 0, transform: tr(-2.4 + i, -11 + i * 1.5) + ' scale(.7)' }], { duration: 1800, delay: (i * .2 - 1) * 1800 })),
  ],
  hover: (el) => [
    anim($(el, '.ds-swim'), [{ transform: tr(0, 0) + ' rotate(0deg)', easing: EOUT }, { offset: .3, transform: tr(0, -5) + ' rotate(-9deg)', easing: SPR }, { transform: tr(0, 0) + ' rotate(0deg)' }], { duration: 1200 }),
    ...part(el, 0, kf([[0, 0], [.15, 16], [.32, -14], [.5, 9], [.7, -4], [1, 0]], dsTail), { duration: 1200, easing: EIO }),
  ],
};
