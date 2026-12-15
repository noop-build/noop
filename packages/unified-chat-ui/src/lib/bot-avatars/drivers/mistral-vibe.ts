import { type Driver, SPR, SPR_BOUNCE, EOUT, STEP, sign, $, weighted, type Geo, type AvatarEl } from '../runtime'
import { msk, clip, ER, CP, part, tr } from './kit-b'

// Mistral Vibe: the pixel M in its five colour-band rows; a wind (le mistral) runs through the rows.
const msRows = (el: AvatarEl, fn: (r: number) => Keyframe[], opts: KeyframeAnimationOptions | ((r: number) => KeyframeAnimationOptions), inf?: boolean) => [0, 1, 2, 3, 4].flatMap((r) => part(el, r, fn(r), typeof opts === 'function' ? opts(r) : opts, inf));
export const mistralVibe: Driver = {
  name: 'Mistral Vibe', palette: 'coral',
  svg: (L, u) => `<defs>${L.rows.map((r: Geo, k: number) => clip(`b${u}c${k}`, r.clip)).join('')}${msk(`b${u}m`, L.rows.map((r: Geo, k: number) => ER(k, r.erase)).join(''))}</defs>
    <path d="${L.d}" fill-rule="evenodd" mask="url(#b${u}m)"/>${L.rows.map((r: Geo, k: number) => CP(u, k, L.d, [50, r.y])).join('')}`,
  beats: {
    gust: (el) => msRows(el, () => [{ transform: tr(0, 0), easing: EOUT }, { offset: .25, transform: tr(3.6, 0), easing: SPR }, { transform: tr(0, 0) }], (r: number) => ({ duration: 1200, delay: r * 70 })),
    shimmy: (el) => { const s = sign() * 1.8; return msRows(el, (r: number) => [[0, 0], [.15, r % 2 ? s : -s], [.4, r % 2 ? -s : s], [.65, 0], [1, 0]].map(([o, x]) => ({ offset: o, transform: tr(x, 0), easing: STEP })), { duration: 800 }); },
  },
  idle: () => weighted([[6, ['gust']], [4, ['shimmy']]]),
  run: (el) => msRows(el, () => [0, 2.6, 0, -2.6, 0].map((x, i) => ({ offset: i / 4, transform: tr(x, 0), easing: 'ease-in-out' })), (r: number) => ({ duration: 1400, delay: (r * .12 - 1) * 1400 }), true),
  hover: (el) => msRows(el, (r: number) => [{ transform: tr(0, 0), easing: EOUT }, { offset: .2, transform: tr(r % 2 ? 4.5 : -4.5, 0), easing: SPR_BOUNCE }, { transform: tr(0, 0) }], (r: number) => ({ duration: 1100, delay: r * 40 })),
};
