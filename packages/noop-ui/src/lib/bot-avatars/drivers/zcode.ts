import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo, type AvatarEl } from '../runtime'
import { LOGOS } from '../geometry'
import { tr } from './kit-c'

// 10. ZCode: Z in three strokes. Energy runs along the stroke order (top bar ->, diagonal down-left,
//     bottom bar ->); the bars snap in toward the diagonal; hover pulls the Z apart into an exploded view.
const zcDirs = () => { const d = LOGOS.zcode.diag; return [[1, 0], d, [1, 0]]; };
const zcRun = (el: AvatarEl, A: number, dur: number, stagger: number) => $$(el, '.zc-p').map((p, i) => { const [x, y] = zcDirs()[i];
  return anim(p, [{ transform: tr(0, 0), easing: EOUT }, { offset: .25, transform: tr(x * A, y * A), easing: SPR }, { transform: tr(0, 0) }], { duration: dur, delay: i * stagger }); });
export const zcode: Driver = {
  name: 'ZCode', palette: 'mint',
  svg: (L) => `<g class="zc-all" style="${O(L.C)}">${L.parts.map((d: Geo) => `<g class="zc-p"><path d="${d}" fill-rule="evenodd"/></g>`).join('')}</g>`,
  beats: {
    zip: (el) => zcRun(el, 2.6, 900, 130),
    snap: (el) => { const p = $$(el, '.zc-p'); return [[0, 2.4], [2, -2.4]].map(([i, x]) => anim(p[i], [{ transform: tr(0, 0), easing: EIO }, { offset: .3, transform: tr(x, 0), easing: SPR_BOUNCE }, { transform: tr(0, 0) }], { duration: 1100 })); },
  },
  idle: () => weighted([[5, ['zip']], [4, ['snap']]]),
  run: (el) => { const P = 1300; return $$(el, '.zc-p').map((p, i) => { const [x, y] = zcDirs()[i];
    return loop(p, [{ offset: 0, transform: tr(0, 0), easing: EOUT }, { offset: .14, transform: tr(x * 4, y * 4), easing: EIO }, { offset: .42, transform: tr(0, 0) }, { offset: 1, transform: tr(0, 0) }], { duration: P, delay: (i / 3 - 1) * P }); }); },
  hover: (el) => { const [dx, dy] = LOGOS.zcode.diag, n = [-dy, dx]; /* normal pointing up-left of the diagonal */ const p = $$(el, '.zc-p');
    return [[0, 4.5, 0], [1, 0, 1], [2, -4.5, 0]].map(([i, k, sc]) => anim(p[i], [{ transform: `${tr(0, 0)} scale(1)`, easing: EOUT }, { offset: .24, transform: `${tr(-n[0] * k, -n[1] * k)} scale(${sc ? .92 : 1})`, easing: SPR_BOUNCE }, { transform: `${tr(0, 0)} scale(1)` }], { duration: 1100 })); },
};
