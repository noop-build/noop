import { type Driver, SPR, EIO, EOUT, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { LOGOS } from '../geometry'
import { tr, kick } from './kit-a'

// 2. Amp: three chevrons of one arrow. Thrust pulses run forward through them; the lead chevron throws an echo.
const NE = (k: number) => tr(k * .7071, -k * .7071);
export const amp: Driver = {
  name: "Amp", palette: 'coral',
  svg: (L) => `${L.ch.map((d: Geo) => `<g class="am-c"><path d="${d}"/></g>`).join('')}<path class="am-ghost" d="${L.ch[2]}" opacity="0"/>`,
  beats: {
    pulse: (el) => $$(el, '.am-c').map((c, i) => anim(c, [{ offset: 0, transform: NE(0), easing: EOUT }, { offset: .3, transform: NE(1.8), easing: EIO }, { offset: 1, transform: NE(0) }], { duration: 800, delay: i * 90 })),
    echo: (el) => [anim($(el, '.am-ghost'), [{ offset: 0, opacity: 0, transform: NE(0), easing: 'linear' }, { offset: .12, opacity: .6, transform: NE(LOGOS.amp.step * .15), easing: EOUT }, { offset: 1, opacity: 0, transform: NE(LOGOS.amp.step) }], { duration: 1000 }),
      anim($$(el, '.am-c')[2], kick(NE(-1), .14, EOUT, SPR), { duration: 700 })],
  },
  idle: () => weighted([[5, ['pulse']], [4, ['echo']]]),
  run: (el) => {
    const P = 1100, st = LOGOS.amp.step;
    return [...$$(el, '.am-c').map((c, i) => loop(c, [{ offset: 0, transform: NE(0), easing: EOUT }, { offset: .22, transform: NE(2.2), easing: EIO }, { offset: .55, transform: NE(0) }, { offset: 1, transform: NE(0) }], { duration: P, delay: i * 120 - P })),
      loop($(el, '.am-ghost'), [{ offset: 0, opacity: 0, transform: NE(2.2) }, { offset: .42, opacity: 0, transform: NE(2.2), easing: 'linear' }, { offset: .47, opacity: .55, transform: NE(2.2 + st * .1), easing: EOUT }, { offset: .95, opacity: 0, transform: NE(st) }, { offset: 1, opacity: 0, transform: NE(st) }], { duration: P, delay: -P })];
  },
  hover: (el) => $$(el, '.am-c').map((c, i) => anim(c, [{ offset: 0, transform: NE(0), easing: 'cubic-bezier(.3,0,.6,1)' }, { offset: .16, transform: NE(-2.2), easing: 'cubic-bezier(.2,.8,.3,1)' }, { offset: .36, transform: NE(4), easing: SPR }, { offset: 1, transform: NE(0) }], { duration: 1200, delay: (2 - i) * 55 })),
};
