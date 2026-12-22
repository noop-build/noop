import { type Driver, SPR, EOUT, FLOW, STEP, pick, sign, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { LOGOS } from '../geometry'
import { tr } from './kit-b'

// Kilo Code: a terminal glyph block. Pieces glitch by pixel steps, the dot blinks as a cursor, the "o" spins like a loader.
export const kilo: Driver = {
  name: 'Kilo Code', palette: 'honey',
  svg: (L) => `<g class="kl-frame" style="${O(L.C)}"><path d="${L.frame}" fill-rule="evenodd"/></g>
    ${L.pieces.map((p: Geo) => `<path class="kl-p" d="${p.d}" fill-rule="evenodd" style="${O(p.c)}"/>`).join('')}
    <g class="kl-o" style="${O(L.oc)}">${L.o.map((d: Geo) => `<path d="${d}" fill-rule="evenodd"/>`).join('')}</g>`,
  beats: {
    glitch: (el) => { const ps = $$(el, '.kl-p'), i = pick([0, 1, 2, 3]), h = LOGOS.kilo.u / 2, s = sign(); return [anim(ps[i], [[0, 0], [.12, s * h], [.24, -s * h * .5], [.36, s * h], [.5, 0], [1, 0]].map(([o, x]) => ({ offset: o, transform: tr(x, 0), easing: STEP })), { duration: 900 })]; },
    cursor: (el) => [anim($$(el, '.kl-p')[4], [...[0, .2, .4, .6, .8].map((o, i): Keyframe => ({ offset: o, opacity: i % 2 ? 0 : 1, easing: STEP })), { offset: 1, opacity: 1 }], { duration: 1400 })],
    spin: (el) => [anim($(el, '.kl-o'), [{ transform: 'rotate(0deg)', easing: SPR }, { transform: 'rotate(180deg)' }], { duration: 1100 })],
  },
  idle: () => weighted([[4, ['glitch']], [3, ['cursor']], [3, ['spin']]]),
  run: (el) => [
    loop($(el, '.kl-o'), [{ offset: 0, transform: 'rotate(0deg)', easing: FLOW }, { offset: .5, transform: 'rotate(180deg)', easing: FLOW }, { offset: 1, transform: 'rotate(360deg)' }], { duration: 1500 }),
    loop($$(el, '.kl-p')[4], [{ opacity: 1, easing: STEP }, { offset: .5, opacity: 0, easing: STEP }, { opacity: 0 }], { duration: 750 }),
    ...$$(el, '.kl-p').slice(0, 4).map((p, i) => loop(p, [{ offset: 0, opacity: 1, easing: STEP }, { offset: .1 + i * .12, opacity: .3, easing: STEP }, { offset: .22 + i * .12, opacity: 1, easing: STEP }, { offset: 1, opacity: 1 }], { duration: 1500 })),
  ],
  hover: (el) => {
    const h = LOGOS.kilo.u / 2, out = [anim($(el, '.kl-frame'), [{ transform: 'scale(1)', easing: EOUT }, { offset: .2, transform: 'scale(1.05)', easing: SPR }, { transform: 'scale(1)' }], { duration: 1000 })];
    $$(el, '.kl-p').forEach((p, i) => { const s = i % 2 ? 1 : -1; out.push(anim(p, [[0, 0, 0], [.08, s * h, 0], [.18, -s * h, h * .5], [.28, s * h * .5, -h * .5], [.4, 0, 0], [1, 0, 0]].map(([o, x, y]) => ({ offset: o, transform: tr(x, y), easing: STEP })), { duration: 1000, delay: i * 30 })); });
    out.push(anim($(el, '.kl-o'), [{ transform: 'rotate(0deg)', easing: SPR }, { offset: .9, transform: 'rotate(180deg)' }, { transform: 'rotate(180deg)' }], { duration: 1000, delay: 200 }));
    return out;
  },
};
