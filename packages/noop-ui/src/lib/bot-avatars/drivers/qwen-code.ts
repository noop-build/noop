import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, sign, O, $, $$, anim, loop, weighted, type Geo, type AvatarEl } from '../runtime'
import { LOGOS } from '../geometry'
import { tr } from './kit-c'

// 7. Qwen Code: three blades of a pinwheel. Each slides along its own axis in clockwise turn (a flow that
//    circulates without the mark rotating); blades shuffle, gather to the middle, burst outward on hover.
const qwBlades = (el: AvatarEl) => $$(el, '.qw-b');
export const qwenCode: Driver = {
  name: 'Qwen Code', palette: 'violet',
  svg: (L) => `<g class="qw-all" style="${O(L.C)}">${L.blades.map((b: Geo) => `<g class="qw-b" style="${O(b.c)}"><path d="${b.d}" fill-rule="evenodd"/></g>`).join('')}</g>`,
  beats: {
    shuffle: (el) => { const i = (Math.random() * 3) | 0, [x, y] = LOGOS['qwen-code'].blades[i].ax, s = sign() * 2.6;
      return [anim(qwBlades(el)[i], [{ transform: tr(0, 0), easing: EOUT }, { offset: .3, transform: tr(x * s, y * s), easing: SPR }, { transform: tr(0, 0) }], { duration: 1100 })]; },
    gather: (el) => qwBlades(el).map((b, i) => { const [x, y] = LOGOS['qwen-code'].blades[i].out;
      return anim(b, [{ transform: `${tr(0, 0)} scale(1)`, easing: EIO }, { offset: .32, transform: `${tr(-x * 2, -y * 2)} scale(.95)`, easing: SPR_BOUNCE }, { transform: `${tr(0, 0)} scale(1)` }], { duration: 1200 }); }),
  },
  idle: () => weighted([[5, ['shuffle']], [4, ['gather']]]),
  run: (el) => { const P = 1500, B = LOGOS['qwen-code'].blades, order = [0, 2, 1];
    return qwBlades(el).map((b, i) => { const [x, y] = B[i].ax, k = order.indexOf(i);
      return loop(b, [{ offset: 0, transform: tr(0, 0), easing: 'cubic-bezier(.3,0,.2,1)' }, { offset: .22, transform: tr(x * 5, y * 5), easing: EIO }, { offset: .55, transform: tr(0, 0) }, { offset: 1, transform: tr(0, 0) }], { duration: P, delay: (k / 3 - 1) * P }); }); },
  hover: (el) => qwBlades(el).map((b, i) => { const [x, y] = LOGOS['qwen-code'].blades[i].out;
    return anim(b, [{ transform: `${tr(0, 0)} rotate(0deg)`, easing: EOUT }, { offset: .24, transform: `${tr(x * 5, y * 5)} rotate(${i % 2 ? -10 : 10}deg)`, easing: SPR_BOUNCE }, { transform: `${tr(0, 0)} rotate(0deg)` }], { duration: 1100 }); }),
};
