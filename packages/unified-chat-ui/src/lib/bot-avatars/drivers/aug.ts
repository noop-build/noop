import { type Driver, SPR_SOFT, SPR_BOUNCE, EIO, EOUT, FLOW, pick, sign, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { tr, kick, wave, T0 } from './kit-a'

// 5. Augment: { • • } is a face. Braces hug the eyes, one eye winks; while working the eyes orbit each other.
export const aug: Driver = {
  name: "Augment", palette: 'lime',
  svg: (L) => `<g class="au-lb"><path d="${L.lb}"/></g><g class="au-rb"><path d="${L.rb}"/></g>
    <g class="au-dots" style="${O(L.C)}">${L.dots.map((d: Geo, i: number) => `<path class="au-d" d="${d}" style="${O(L.dc[i])}"/>`).join('')}</g>`,
  beats: {
    hug: (el) => [anim($(el, '.au-lb'), kick(tr(2.4, 0), .3, 'cubic-bezier(.3,0,.2,1)'), { duration: 1100 }), anim($(el, '.au-rb'), kick(tr(-2.4, 0), .3, 'cubic-bezier(.3,0,.2,1)'), { duration: 1100 })],
    wink: (el) => [anim($$(el, '.au-d')[1], [{ offset: 0, transform: 'scale(1,1)', easing: 'ease-in' }, { offset: .3, transform: 'scale(1.1,.12)' }, { offset: .62, transform: 'scale(1.1,.12)', easing: EOUT }, { offset: 1, transform: 'scale(1,1)' }], { duration: 560 })],
    glance: (el) => { const s = sign(); return [anim($(el, '.au-dots'), [{ offset: 0, transform: T0, easing: EIO }, { offset: .28, transform: tr(s * 2.4, 0) }, { offset: .5, transform: tr(s * 2.4, 0), easing: SPR_SOFT }, { offset: 1, transform: T0 }], { duration: 1300 })]; },
  },
  idle: () => weighted([[3, ['hug']], [3, ['wink']], [3, ['glance']]]),
  run: (el) => {
    const P = 1300, br = (x: number) => [{ offset: 0, transform: T0, easing: EIO }, { offset: .5, transform: tr(x, 0), easing: EIO }, { offset: 1, transform: T0 }];
    return [loop($(el, '.au-dots'), [{ offset: 0, transform: 'rotate(0deg)', easing: FLOW }, { offset: 1, transform: 'rotate(180deg)' }], { duration: P }),
      loop($(el, '.au-lb'), br(2), { duration: P }), loop($(el, '.au-rb'), br(-2), { duration: P })];
  },
  hover: (el) => [anim($(el, '.au-lb'), kick(tr(-3, 0), .25, EOUT, SPR_BOUNCE), { duration: 1100 }), anim($(el, '.au-rb'), kick(tr(3, 0), .25, EOUT, SPR_BOUNCE), { duration: 1100 }),
    anim($(el, '.au-dots'), kick(tr(0, -3), .25, EOUT, SPR_BOUNCE), { duration: 1100, delay: 60 })],
};

// half turn of a column pair; it tucks in (scale) mid-turn so it never sweeps over the neighbouring columns
const ahTurn = (s: number, end = 1) => [{ offset: 0, transform: 'rotate(0deg) scale(1)', easing: 'cubic-bezier(.45,0,.55,1)' }, { offset: end * .5, transform: `rotate(${s * 90}deg) scale(.62)`, easing: 'cubic-bezier(.45,0,.55,1)' }, { offset: end, transform: `rotate(${s * 180}deg) scale(1)` }, ...(end < 1 ? [{ offset: 1, transform: `rotate(${s * 180}deg) scale(1)` }] : [])];
// 6. Autohand: a 4x2 bank of dots worked like hands — columns juggle their pair (half turn), a wave runs across.
export const autohand: Driver = {
  name: "Autohand", palette: 'graphite',
  svg: (L) => L.cols.map((c: Geo) => `<g class="ah-col" style="${O(c.c)}">${c.dots.map((d: Geo) => `<path class="ah-d" d="${d.d}" style="${O(d.c)}"/>`).join('')}</g>`).join(''),
  beats: {
    wave: (el) => $$(el, '.ah-d').map((d, j) => anim(d, kick(tr(0, -3.2), .32, EOUT, SPR_SOFT), { duration: 1000, delay: (j >> 1) * 90 + (j & 1) * 45 })),
    juggle: (el) => [anim(pick($$(el, '.ah-col')), ahTurn(sign()), { duration: 1000 })],
  },
  idle: () => weighted([[4, ['wave']], [4, ['juggle']], [1, ['wave', 'juggle']]]),
  run: (el) => { const P = 1800; return $$(el, '.ah-col').map((c, i) => loop(c, ahTurn(1, .36), { duration: P, delay: i * 170 - P })); },
  hover: (el, side = 1) => $$(el, '.ah-d').map((d, j) => { const c = j >> 1; return anim(d, kick('scale(1.3)', .3, EOUT, SPR_BOUNCE, 'scale(1)'), { duration: 900, delay: (side > 0 ? 3 - c : c) * 70 + (j & 1) * 25 }); }),
};
