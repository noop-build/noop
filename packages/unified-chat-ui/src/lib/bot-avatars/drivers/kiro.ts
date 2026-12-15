import { type Driver, SPR, EIO, EOUT, sign, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { LOGOS } from '../geometry'
import { msk, clip, ER, CP, part, sh, tr, blink, kf } from './kit-b'

// Kiro: a ghost. Eyes blink and glance, the skirt flutters by shear below the waist, the ghost floats.
const krS = (s: number) => sh(LOGOS.kiro.skirt.a, s);
export const kiro: Driver = {
  name: 'Kiro', palette: 'violet',
  svg: (L, u) => `<defs>${clip(`b${u}c0`, L.skirt.clip)}${msk(`b${u}m`, L.eyes.map((d: Geo, i: number) => `<g class="kr-eyes"><path class="kr-eye" d="${d}" fill="#000" style="${O(L.ec[i])}"/></g>`).join('') + ER(0, L.skirt.erase))}</defs>
    <g class="kr-float"><g class="kr-body" style="${O(L.base)}"><path d="${L.body}" mask="url(#b${u}m)"/>${CP(u, 0, L.body, L.skirt.o)}</g></g>`,
  beats: {
    blink: (el) => $$(el, '.kr-eye').map((e) => anim(e, blink, { duration: 230, iterations: Math.random() < .3 ? 2 : 1 })),
    glance: (el) => { const s = sign() * 1.7; return $$(el, '.kr-eyes').map((e) => anim(e, [{ transform: tr(0, 0) }, { offset: .22, transform: tr(s, 0) }, { offset: .7, transform: tr(s, 0) }, { transform: tr(0, 0) }], { duration: 1500, easing: EIO })); },
    flutter: (el) => [...part(el, 0, kf([[0, 0], [.2, 9], [.45, -7], [.7, 3.5], [1, 0]], krS), { duration: 1500, easing: EIO }),
      anim($(el, '.kr-float'), [{ transform: tr(0, 0) }, { offset: .4, transform: tr(0, -2) }, { transform: tr(0, 0) }], { duration: 1500, easing: EIO })],
  },
  idle: () => weighted([[4, ['blink']], [3, ['glance']], [3, ['flutter']]]),
  run: (el) => [
    loop($(el, '.kr-float'), [{ transform: tr(0, 0) }, { offset: .5, transform: tr(0, -2.6) }, { transform: tr(0, 0) }], { duration: 1600, easing: EIO }),
    ...part(el, 0, kf([[0, -7], [.5, 7], [1, -7]], krS), { duration: 800, easing: EIO }, true),
    ...$$(el, '.kr-eyes').map((e) => loop(e, [{ transform: tr(-1.4, 0) }, { offset: .4, transform: tr(-1.4, 0) }, { offset: .5, transform: tr(1.4, 0) }, { offset: .9, transform: tr(1.4, 0) }, { transform: tr(-1.4, 0) }], { duration: 3200, easing: EIO })),
  ],
  hover: (el) => [
    anim($(el, '.kr-body'), [[0, 1, 1], [.14, 1.08, .9], [.36, .94, 1.08], [.58, 1.03, .97], [.8, .99, 1.01], [1, 1, 1]].map(([o, x, y]) => ({ offset: o, transform: `scale(${x},${y})`, easing: 'ease-in-out' })), { duration: 1000 }),
    ...$$(el, '.kr-eye').map((e) => anim(e, [{ transform: 'scale(1,1)', easing: EOUT }, { offset: .25, transform: 'scale(1.3,1.3)', easing: SPR }, { transform: 'scale(1,1)' }], { duration: 1000 })),
    ...part(el, 0, kf([[0, 0], [.2, -10], [.45, 7], [.7, -3], [1, 0]], krS), { duration: 1000, easing: EIO }),
  ],
};
