import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, STEP, sign, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { LOGOS } from '../geometry'
import { tr, H, HL, kick, wave, ef } from './kit-a'

// 1. Aider: a pixel "a" typed in a terminal. Its five pixel rows are clip bands that slide like lines being
//    rewritten; the counter doubles as a block cursor; the foot pixel taps like a key.
export const aider: Driver = {
  name: "Aider", palette: 'mint',
  svg: (L, u) => {
    const band = (i: number) => { const [a, b] = L.rows[i]; return [a - (i ? .5 : 6), b + (i < 4 ? .5 : 6)]; };
    return `<defs>${L.rows.map((_: Geo, i: number) => { const [a, b] = band(i); return `<clipPath id="ad${i}-${u}"><rect x="${L.x0}" y="${a}" width="${(i === 4 ? L.footX : L.x1) - L.x0}" height="${b - a}"/></clipPath>`; }).join('')}
      <clipPath id="adf-${u}"><rect x="${L.footX}" y="${band(4)[0]}" width="${L.x1 - L.footX}" height="${band(4)[1] - band(4)[0]}"/></clipPath></defs>
      <g class="ga-base"><path d="${L.d}" ${ef}/></g>
      <g class="ga-parts" opacity="0">${L.rows.map((_: Geo, i: number) => `<g class="ad-row"><path d="${L.d}" ${ef} clip-path="url(#ad${i}-${u})"/>${i === 4 ? `<g class="ad-foot" style="${O(L.footC)}"><path d="${L.d}" ${ef} clip-path="url(#adf-${u})"/></g>` : ''}</g>`).join('')}</g>
      <path class="ad-cur" d="${L.hole}" opacity="0"/>`;
  },
  beats: {
    caret: (el) => [anim($(el, '.ad-cur'), [0, .2, .4, .6, .8, 1].map((o, i) => ({ offset: o, opacity: i % 2 ? 0 : 1, easing: STEP })), { duration: 1500 })],
    tap: (el) => H(el, [anim($(el, '.ad-foot'), kick(tr(0, 2.6), .2, 'cubic-bezier(.3,0,.5,1)', SPR_BOUNCE), { duration: 900 })]),
    retype: (el) => { const i = (Math.random() * 4) | 0, s = sign() * LOGOS.aider.u * .5; return H(el, [anim($$(el, '.ad-row')[i], kick(tr(s, 0), .3, EIO, SPR), { duration: 1200 })]); },
  },
  idle: () => weighted([[3, ['caret']], [3, ['tap']], [3, ['retype']], [1, ['retype', 'caret']]]),
  run: (el) => {
    const P = 1700, rows = $$(el, '.ad-row'), f = wave([0, 2.4, 0, -2.4, 0], (v: number) => tr(v, 0)), o = (i: number) => ({ duration: P, delay: i * P * .1 - P });
    return HL(el, rows.map((r, i) => loop(r, f, o(i))));
  },
  hover: (el, side = 1) => H(el, $$(el, '.ad-row').map((r, i) => anim(r, kick(tr((2 - i) * 1.8 * side, 0), .26, EOUT, SPR_BOUNCE), { duration: 1100, delay: i * 30 }))),
};
