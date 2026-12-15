import { type Driver, SPR_SOFT, EIO, EOUT, O, $, anim, loop, weighted, type Geo, type AvatarEl } from '../runtime'
import { LOGOS } from '../geometry'
import { msk, clip, ER, CP, part, sh, tr } from './kit-b'

// Goose: wings flap by foreshortening along their axis about the wing root; the body bobs and glides on the diagonal.
const gsW = (i: number, sy: number, s = 0) => { const w = LOGOS.goose.wings[i]; return sh(w.a, s * w.sg, sy); };
const gsFlap = (el: AvatarEl, pts: number[][], opts: KeyframeAnimationOptions, inf?: boolean) => [0, 1].flatMap((i) => part(el, i, pts.map(([o, sy, s]) => ({ offset: o, transform: gsW(i, sy, s) })), opts, inf));
export const goose: Driver = {
  name: 'Goose', palette: 'mint',
  svg: (L, u) => `<defs>${L.wings.map((w: Geo, k: number) => clip(`b${u}c${k}`, w.clip)).join('')}${msk(`b${u}m`, L.wings.map((w: Geo, k: number) => ER(k, w.erase)).join(''))}</defs>
    <g class="gs-fly" style="${O(L.C)}"><path d="${L.d}" fill-rule="evenodd" mask="url(#b${u}m)"/>${L.wings.map((w: Geo, k: number) => CP(u, k, L.d, w.o)).join('')}</g>`,
  beats: {
    flap: (el) => [...gsFlap(el, [[0, 1, 0], [.35, .7, 6], [.7, 1.05, -2], [1, 1, 0]], { duration: 950, easing: EIO }),
      anim($(el, '.gs-fly'), [{ transform: tr(0, 0) }, { offset: .35, transform: tr(0, 1.2) }, { offset: .7, transform: tr(0, -1) }, { transform: tr(0, 0) }], { duration: 950, easing: EIO })],
    glide: (el) => [anim($(el, '.gs-fly'), [{ transform: tr(0, 0) + ' rotate(0deg)', easing: EIO }, { offset: .45, transform: tr(1.6, -1.6) + ' rotate(-4deg)', easing: SPR_SOFT }, { transform: tr(0, 0) + ' rotate(0deg)' }], { duration: 2200 })],
  },
  idle: () => weighted([[6, ['flap']], [4, ['glide']]]),
  run: (el) => [...gsFlap(el, [[0, 1, 0], [.5, .68, 6], [1, 1, 0]], { duration: 760, easing: EIO }, true),
    loop($(el, '.gs-fly'), [{ transform: tr(0, -1) }, { offset: .5, transform: tr(0, 1) }, { transform: tr(0, -1) }], { duration: 760, easing: EIO })],
  hover: (el) => [...gsFlap(el, [[0, 1, 0], [.2, .6, 8], [.4, 1.06, -2], [.6, .65, 7], [.82, 1.03, -1], [1, 1, 0]], { duration: 1200, easing: EIO }),
    anim($(el, '.gs-fly'), [{ transform: tr(0, 0), easing: EOUT }, { offset: .4, transform: tr(1.8, -4.5), easing: SPR_SOFT }, { transform: tr(0, 0) }], { duration: 1200 })],
};
