import { type Driver, SPR, SPR_SOFT, SPR_BOUNCE, EIO, EOUT, sign, $, weighted, type Geo, type LogoGeometry } from '../runtime'
import { LOGOS } from '../geometry'
import { msk, clip, ER, CP, part, tr } from './kit-b'

// Devin: hex modules undock from the socket along their own axis and dock back.
const dvT = (L: LogoGeometry, i: number, s: number) => tr(L.lobes[i].v[0] * s, L.lobes[i].v[1] * s);
export const devin: Driver = {
  name: 'Devin', palette: 'sky',
  svg: (L, u) => `<defs>${L.lobes.map((l: Geo, i: number) => clip(`b${u}c${i}`, l.clip)).join('')}${msk(`b${u}m`, L.lobes.map((l: Geo, i: number) => ER(i, l.erase)).join(''))}</defs>
    <path d="${L.d}" fill-rule="evenodd" mask="url(#b${u}m)"/>${L.lobes.map((l: Geo, i: number) => CP(u, i, L.d, L.C)).join('')}`,
  beats: {
    undock: (el) => { const L = LOGOS.devin, i = (Math.random() * 3) | 0; return part(el, i, [{ transform: dvT(L, i, 0), easing: EOUT }, { offset: .26, transform: dvT(L, i, 4.6), easing: SPR }, { transform: dvT(L, i, 0) }], { duration: 1300 }); },
    ripple: (el) => { const L = LOGOS.devin, s = sign(); return [0, 1, 2].flatMap((j) => { const i = (3 + j * s) % 3; return part(el, i, [{ transform: dvT(L, i, 0), easing: EOUT }, { offset: .3, transform: dvT(L, i, 2.4), easing: SPR_SOFT }, { transform: dvT(L, i, 0) }], { duration: 900, delay: j * 150 }); }); },
  },
  idle: () => weighted([[6, ['undock']], [4, ['ripple']]]),
  run: (el) => { const L = LOGOS.devin, P = 1500; return [0, 1, 2].flatMap((i) => part(el, i, [{ offset: 0, transform: dvT(L, i, 0), easing: EOUT }, { offset: .2, transform: dvT(L, i, 4), easing: EIO }, { offset: .5, transform: dvT(L, i, 0) }, { offset: 1, transform: dvT(L, i, 0) }], { duration: P, delay: (i / 3 - 1) * P }, true)); },
  hover: (el) => { const L = LOGOS.devin; return [0, 1, 2].flatMap((i) => part(el, i, [{ transform: dvT(L, i, 0), easing: EOUT }, { offset: .2, transform: dvT(L, i, 6.5), easing: SPR_BOUNCE }, { transform: dvT(L, i, 0) }], { duration: 1150 })); },
};
