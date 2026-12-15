import { type Driver, SPR, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'

// 4. Gemini: 4-point star breathes on alternating axes; sparkles are scaled copies of the same star.
export const gemini: Driver = {
  svg: (L) => `<g class="gm-turn" style="${O(L.C)}"><g class="gm-spin" style="${O(L.C)}"><g class="gm-breath" style="${O(L.C)}"><path d="${L.d}"/></g></g></g>
    ${L.sparks.map((s: Geo) => `<path class="gm-sp" d="${s.d}" opacity="0" style="${O(s.c)}"/>`).join('')}
    <g class="gm-orb" opacity="0" style="${O(L.C)}"><path class="gm-os" d="${L.orbit.d}" style="${O(L.orbit.c)}"/></g>`,
  beats: {
    breathe: (el) => [anim($(el, '.gm-breath'), [{ transform: 'scale(1,1)' }, { offset: .32, transform: 'scale(1.07,.93)' }, { offset: .68, transform: 'scale(.94,1.06)' }, { transform: 'scale(1,1)' }], { duration: 2400, easing: EIO })],
    sparkle: (el) => $$(el, '.gm-sp').sort(() => Math.random() - .5).slice(0, 1 + Number(Math.random() < .5)).map((s, k) =>
      anim(s, [{ opacity: 0, transform: 'scale(0) rotate(0deg)', easing: EOUT }, { offset: .4, opacity: 1, transform: 'scale(1) rotate(20deg)', easing: 'ease-in' }, { opacity: 0, transform: 'scale(.2) rotate(45deg)' }], { duration: 1100, delay: k * 260 })),
    turn: (el) => [anim($(el, '.gm-turn'), [{ transform: 'rotate(0deg)', easing: SPR }, { transform: 'rotate(90deg)' }], { duration: 1100 })],
  },
  idle: () => weighted([[4, ['breathe']], [3, ['sparkle']], [2, ['turn']], [1, ['breathe', 'sparkle']]]),
  run: (el) => [
    loop($(el, '.gm-spin'), [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 7000 }),
    loop($(el, '.gm-breath'), [{ transform: 'scale(1)' }, { transform: 'scale(1.08)' }, { transform: 'scale(1)' }], { duration: 1400, easing: EIO }),
    loop($(el, '.gm-orb'), [{ opacity: 1, transform: 'rotate(0deg)' }, { opacity: 1, transform: 'rotate(360deg)' }], { duration: 2600 }),
    loop($(el, '.gm-os'), [{ transform: 'rotate(0deg) scale(1)' }, { transform: 'rotate(-180deg) scale(.7)' }, { transform: 'rotate(-360deg) scale(1)' }], { duration: 1300 }),
  ],
  hover: (el) => [anim($(el, '.gm-turn'), [{ transform: 'rotate(0deg) scale(1)', easing: EOUT }, { offset: .22, transform: 'rotate(25deg) scale(1.16)', easing: SPR }, { transform: 'rotate(90deg) scale(1)' }], { duration: 1200 })],
};
