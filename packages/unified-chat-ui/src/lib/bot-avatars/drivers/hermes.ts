import { type Driver, SPR, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { LOGOS } from '../geometry'
import { msk, clip, ER, CP, part, sh, tr, blink, kf } from './kit-b'

// Hermes: the portrait blinks, the bang highlights shimmer, the right hair lifts in a breeze.
const hmH = (s: number) => sh(LOGOS.hermes.hairR.a, s);
export const hermes: Driver = {
  name: 'Hermes', palette: 'orchid',
  svg: (L, u) => `<defs>${clip(`b${u}c0`, L.hairR.clip)}${msk(`b${u}m`, L.hl.map((h: Geo) => `<path class="hm-h" d="${h.d}" fill="#000" style="${O(h.o)}"/>`).join('') + ER(0, L.hairR.erase))}</defs>
    <g class="hm-head" style="${O(L.neck)}"><path d="${L.base}" fill-rule="evenodd" mask="url(#b${u}m)"/>${CP(u, 0, L.full, L.hairR.o)}
    <path class="hm-eye" d="${L.eye}" fill-rule="evenodd" style="${O(L.ec)}"/></g>`,
  beats: {
    blink: (el) => [anim($(el, '.hm-eye'), blink, { duration: 260, iterations: Math.random() < .3 ? 2 : 1 })],
    breeze: (el) => part(el, 0, kf([[0, 0], [.3, -11], [.62, 6], [.84, -2], [1, 0]], hmH), { duration: 2000, easing: EIO }),
    shimmer: (el) => $$(el, '.hm-h').map((h, i) => anim(h, [{ transform: 'scale(1)' }, { offset: .4, transform: 'scale(1.4,2)' }, { transform: 'scale(1)' }], { duration: 600, delay: i * 70, easing: EIO })),
  },
  idle: () => weighted([[4, ['blink']], [3, ['breeze']], [3, ['shimmer']]]),
  run: (el) => [
    ...part(el, 0, kf([[0, -8], [.5, 6], [1, -8]], hmH), { duration: 2200, easing: EIO }, true),
    ...$$(el, '.hm-h').map((h, i) => loop(h, [{ offset: 0, transform: 'scale(1)' }, { offset: .2, transform: 'scale(1.4,2)' }, { offset: .45, transform: 'scale(1)' }, { offset: 1, transform: 'scale(1)' }], { duration: 1600, delay: (i / 8 - 1) * 1600 * .6, easing: EIO })),
    loop($(el, '.hm-eye'), [{ offset: 0, transform: 'scale(1,1)' }, { offset: .9, transform: 'scale(1,1)', easing: 'ease-in' }, { offset: .935, transform: 'scale(1,.08)', easing: 'ease-out' }, { offset: .97, transform: 'scale(1,1)' }, { transform: 'scale(1,1)' }], { duration: 3200 }),
    loop($(el, '.hm-head'), [{ transform: tr(0, 0) + ' rotate(0deg)' }, { offset: .5, transform: tr(0, -.8) + ' rotate(-1.5deg)' }, { transform: tr(0, 0) + ' rotate(0deg)' }], { duration: 2200, easing: EIO }),
  ],
  hover: (el) => [
    anim($(el, '.hm-head'), [{ transform: tr(0, 0) + ' rotate(0deg)', easing: EOUT }, { offset: .28, transform: tr(0, -2.4) + ' rotate(-4deg)', easing: SPR }, { transform: tr(0, 0) + ' rotate(0deg)' }], { duration: 1150 }),
    ...part(el, 0, kf([[0, 0], [.25, -14], [.5, 8], [.75, -3], [1, 0]], hmH), { duration: 1150, easing: EIO }),
    anim($(el, '.hm-eye'), blink, { duration: 260, delay: 140 }),
  ],
};
