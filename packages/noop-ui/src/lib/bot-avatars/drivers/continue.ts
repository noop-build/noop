import { type Driver, SPR, SPR_SOFT, EIO, EOUT, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { LOGOS } from '../geometry'
import { tr, kick, T0 } from './kit-a'

// 11. Continue: a hexagon ring of fifteen segments. A radial ripple travels round it; layers breathe; hover bursts it.
const out = (s: Geo, k: number) => tr(s.u[0] * k, s.u[1] * k);
export const continueDriver: Driver = {
  name: "Continue", palette: 'orchid',
  svg: (L) => L.segs.map((s: Geo) => `<path class="ct-s" d="${s.d}"/>`).join(''),
  beats: {
    sweep: (el) => $$(el, '.ct-s').map((n, i) => { const s = LOGOS.continue.segs[i]; return anim(n, [{ offset: 0, transform: T0, easing: EOUT }, { offset: .35, transform: out(s, 1.7), easing: EIO }, { offset: 1, transform: T0 }], { duration: 700, delay: s.a / 360 * 1000 }); }),
    breathe: (el) => { const S = LOGOS.continue.segs, m = [...S.map((s: Geo) => s.r)].sort((a, b) => a - b)[S.length >> 1]; return $$(el, '.ct-s').map((n, i) => anim(n, [{ offset: 0, transform: T0, easing: EIO }, { offset: .4, transform: out(S[i], S[i].r < m ? -1.1 : 1.3) }, { offset: .58, transform: out(S[i], S[i].r < m ? -1.1 : 1.3), easing: SPR_SOFT }, { offset: 1, transform: T0 }], { duration: 1800 })); },
  },
  idle: () => weighted([[5, ['sweep']], [4, ['breathe']]]),
  run: (el) => { const P = 1500; return $$(el, '.ct-s').map((n, i) => { const s = LOGOS.continue.segs[i]; return loop(n, [{ offset: 0, transform: T0, easing: EOUT }, { offset: .18, transform: out(s, 1.8), easing: EIO }, { offset: .45, transform: T0 }, { offset: 1, transform: T0 }], { duration: P, delay: s.a / 360 * P - P }); }); },
  hover: (el, side = 1) => $$(el, '.ct-s').map((n, i) => { const s = LOGOS.continue.segs[i], a0 = side > 0 ? 90 : 270, da = Math.abs(((s.a - a0 + 540) % 360) - 180);
    return anim(n, kick(out(s, 3.6), .25, EOUT, SPR), { duration: 1100, delay: da / 180 * 160 }); }),
};
