import { type Driver, SPR, SPR_BOUNCE, EOUT, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { tr } from './kit-b'

// MiMo Code: a wordmark. Letters hop like typing, the i-dots bounce, the two arcs of the "O" spin like a loader.
const hop = (h: number, _opts?: KeyframeAnimationOptions) => [{ transform: tr(0, 0), easing: EOUT }, { offset: .3, transform: tr(0, -h), easing: SPR_BOUNCE }, { transform: tr(0, 0) }];
export const mimoCode: Driver = {
  name: 'MiMo Code', palette: 'tangerine',
  svg: (L) => `${L.top.map((g: Geo) => `<path class="mm-t" d="${g.d}" fill-rule="evenodd" style="${O(g.o)}"/>`).join('')}
    ${L.dots.map((g: Geo) => `<path class="mm-d" d="${g.d}" style="${O(g.o)}"/>`).join('')}
    ${L.bot.map((g: Geo) => `<path class="mm-b" d="${g.d}" fill-rule="evenodd" style="${O(g.o)}"/>`).join('')}
    <g class="mm-b"><path class="mm-o" d="${L.O}" style="${O(L.oc)}"/></g>`,
  beats: {
    dots: (el) => $$(el, '.mm-d').map((d, i) => anim(d, hop(3), { duration: 900, delay: i * 140 })),
    spin: (el) => [anim($(el, '.mm-o'), [{ transform: 'rotate(0deg)', easing: 'cubic-bezier(.6,0,.3,1)' }, { transform: 'rotate(360deg)' }], { duration: 1300 })],
    type: (el) => $$(el, '.mm-b').map((b, i) => anim(b, hop(2), { duration: 800, delay: i * 90 })),
  },
  idle: () => weighted([[4, ['dots']], [3, ['spin']], [3, ['type']]]),
  run: (el) => [
    loop($(el, '.mm-o'), [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 1100 }),
    ...$$(el, '.mm-b').map((b, i) => loop(b, [{ offset: 0, transform: tr(0, 0), easing: EOUT }, { offset: .14, transform: tr(0, -1.8), easing: 'ease-in' }, { offset: .3, transform: tr(0, 0) }, { offset: 1, transform: tr(0, 0) }], { duration: 1200, delay: i * 110 - 1200 })),
    ...$$(el, '.mm-d').map((d, i) => loop(d, [{ offset: 0, transform: tr(0, 0), easing: EOUT }, { offset: .3, transform: tr(0, -2.4), easing: 'ease-in' }, { offset: .6, transform: tr(0, 0) }, { offset: 1, transform: tr(0, 0) }], { duration: 600, delay: i * 300 - 600 })),
  ],
  hover: (el) => {
    const t = $$(el, '.mm-t'), d = $$(el, '.mm-d'), b = $$(el, '.mm-b');
    return [...t.map((x, i) => anim(x, hop(3), { duration: 900, delay: i * 45 })), ...d.map((x, i) => anim(x, hop(4.5), { duration: 900, delay: [1, 5][i] * 45 })),
      ...b.map((x, i) => anim(x, hop(3), { duration: 900, delay: 120 + i * 60 })), anim($(el, '.mm-o'), [{ transform: 'rotate(0deg)', easing: SPR }, { transform: 'rotate(180deg)' }], { duration: 1000, delay: 200 })];
  },
};
