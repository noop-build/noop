import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, anim, weighted, type Geo, type AvatarEl, type LogoGeometry } from '../runtime'
import { msk, clip, ER, CP, part, tr } from './kit-b'

// Freebuff: the nested f/F glyphs telescope their arms and stems like a press; the inner f tucks into the corner.
const fbP = (L: LogoGeometry, u: number) => `<defs>${L.parts.map((p: Geo, k: number) => clip(`b${u}c${k}`, p.clip)).join('')}${msk(`b${u}m0`, ER(0, L.parts[0].erase) + ER(1, L.parts[1].erase))}${msk(`b${u}m1`, ER(2, L.parts[2].erase) + ER(3, L.parts[3].erase))}</defs>`;
const fbX = (el: AvatarEl, k: number, d: number, opts: KeyframeAnimationOptions, inf?: boolean) => part(el, k, [{ transform: tr(0, 0), easing: inf ? EIO : EOUT }, { offset: inf ? .2 : .3, transform: k % 2 ? tr(0, d) : tr(d, 0), easing: inf ? EIO : SPR }, { offset: inf ? .5 : 1, transform: tr(0, 0) }, ...(inf ? [{ offset: 1, transform: tr(0, 0) }] : [])], opts, inf);
export const freebuff: Driver = {
  name: 'Freebuff', palette: 'lime',
  svg: (L, u) => `${fbP(L, u)}<path d="${L.outer}" mask="url(#b${u}m0)"/>${CP(u, 0, L.outer, L.ic)}${CP(u, 1, L.outer, L.ic)}
    <g class="fb-in" style="${O(L.ic)}"><path d="${L.inner}" mask="url(#b${u}m1)"/>${CP(u, 2, L.inner, L.ic)}${CP(u, 3, L.inner, L.ic)}</g>`,
  beats: {
    reach: (el) => [...fbX(el, 0, 5, { duration: 1200 }), ...fbX(el, 2, 3.4, { duration: 1200, delay: 90 })],
    drop: (el) => [...fbX(el, 1, 4.2, { duration: 1200 }), ...fbX(el, 3, 3.2, { duration: 1200, delay: 90 })],
    tuck: (el) => [anim($(el, '.fb-in'), [{ transform: tr(0, 0), easing: EOUT }, { offset: .28, transform: tr(-2, -2), easing: SPR }, { transform: tr(0, 0) }], { duration: 1100 })],
  },
  idle: () => weighted([[3, ['reach']], [3, ['drop']], [3, ['tuck']], [1, ['reach', 'drop']]]),
  run: (el) => { const P = 1400; return [...fbX(el, 0, 4.4, { duration: P }, true), ...fbX(el, 3, 3.2, { duration: P }, true), ...fbX(el, 1, 4.4, { duration: P, delay: -P / 2 }, true), ...fbX(el, 2, 3.2, { duration: P, delay: -P / 2 }, true)]; },
  hover: (el) => [
    anim($(el, '.fb-in'), [{ transform: tr(0, 0) + ' scale(1)', easing: EOUT }, { offset: .22, transform: tr(2.2, 2.2) + ' scale(1.05)', easing: SPR_BOUNCE }, { transform: tr(0, 0) + ' scale(1)' }], { duration: 1100 }),
    ...fbX(el, 0, 4.4, { duration: 1100 }), ...fbX(el, 1, 4.4, { duration: 1100 }),
  ],
};
