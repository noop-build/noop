import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { msk } from './kit-b'

// Droid: a fan. The eight-arm rotor turns in 45deg gusts (its own symmetry); petal holes chase round like blades.
export const droid: Driver = {
  name: 'Droid', palette: 'graphite',
  svg: (L, u) => `<defs>${msk(`b${u}m`, L.holes.map((h: Geo) => `<path class="dr-h" d="${h.d}" fill="#000" style="${O(h.c)}"/>`).join(''))}</defs>
    <g class="dr-spin" style="${O(L.C)}"><path d="${L.sil}" mask="url(#b${u}m)"/></g>`,
  beats: {
    gust: (el) => [anim($(el, '.dr-spin'), [{ transform: 'rotate(0deg)', easing: 'cubic-bezier(.4,0,.6,1)' }, { offset: .16, transform: 'rotate(-7deg)', easing: SPR }, { transform: 'rotate(45deg)' }], { duration: 1600 })],
    chase: (el) => $$(el, '.dr-h').map((h, i) => anim(h, [{ transform: 'scale(1)' }, { offset: .4, transform: 'scale(.62)' }, { transform: 'scale(1)' }], { duration: 560, delay: i * 85, easing: EIO })),
  },
  idle: () => weighted([[5, ['gust']], [4, ['chase']], [1, ['gust', 'chase']]]),
  run: (el) => [
    loop($(el, '.dr-spin'), [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 2600 }),
    ...$$(el, '.dr-h').map((h, i) => loop(h, [{ offset: 0, transform: 'scale(1)' }, { offset: .22, transform: 'scale(.6)' }, { offset: .5, transform: 'scale(1)' }, { offset: 1, transform: 'scale(1)' }], { duration: 1300, delay: (i / 8 - 1) * 1300, easing: EIO })),
  ],
  hover: (el) => [
    anim($(el, '.dr-spin'), [{ transform: 'rotate(0deg)', easing: EOUT }, { offset: .3, transform: 'rotate(52deg)', easing: SPR }, { transform: 'rotate(45deg)' }], { duration: 1200 }),
    ...$$(el, '.dr-h').map((h) => anim(h, [{ transform: 'scale(1)', easing: 'ease-in' }, { offset: .22, transform: 'scale(.4)', easing: SPR_BOUNCE }, { transform: 'scale(1)' }], { duration: 1200 })),
  ],
};
