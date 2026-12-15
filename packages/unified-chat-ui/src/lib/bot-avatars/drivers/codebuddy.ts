import { type Driver, SPR, EOUT, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { tr, H, HL, wave, T0 } from './kit-a'

// 8. CodeBuddy: a cat peeking up from the tile's floor. Ear twitches, slit eyes blink, it ducks and pops back.
const slit = (s: number) => `rotate(60deg) scale(${s},1) rotate(-60deg)`;
const earTwitch = [[0, 0], [.15, -10], [.3, 3], [.45, -7], [.65, 0], [1, 0]].map(([o, a]) => ({ offset: o, transform: `rotate(${a}deg)`, easing: 'ease-in-out' }));
export const codebuddy: Driver = {
  name: "CodeBuddy", palette: 'violet',
  svg: (L, u) => { const [x, y, w, h] = L.box; return `<defs><clipPath id="cbb-${u}"><rect x="${x - 4}" y="${y - 4}" width="${w + 4.6}" height="${h + 4.6}"/></clipPath>
    <clipPath id="cbe-${u}"><path d="${L.earClip}"/></clipPath><clipPath id="cbr-${u}" clip-rule="evenodd"><path d="${L.bodyClip}" clip-rule="evenodd"/></clipPath></defs>
    <g clip-path="url(#cbb-${u})"><g class="cb-peek" style="${O(L.base)}">
    <g class="ga-base"><path d="${L.head}"/></g>
    <g class="ga-parts" opacity="0"><path d="${L.head}" clip-path="url(#cbr-${u})"/><g class="cb-ear" style="${O(L.pivot)}"><path d="${L.head}" clip-path="url(#cbe-${u})"/></g></g>
    <g class="cb-eyes">${L.eyes.map((d: Geo, i: number) => `<path class="cb-eye" d="${d}" style="${O(L.ec[i])}"/>`).join('')}</g></g></g>`; },
  beats: {
    blink: (el) => { const n = Math.random() < .3 ? 2 : 1; return $$(el, '.cb-eye').map((e) => anim(e, [{ offset: 0, transform: slit(1), easing: 'ease-in' }, { offset: .45, transform: slit(.2), easing: 'ease-out' }, { offset: 1, transform: slit(1) }], { duration: 260, iterations: n })); },
    twitch: (el) => H(el, [anim($(el, '.cb-ear'), earTwitch, { duration: 700 })]),
    duck: (el) => [anim($(el, '.cb-peek'), [{ offset: 0, transform: T0, easing: 'cubic-bezier(.5,0,.7,.4)' }, { offset: .3, transform: tr(0, 6) }, { offset: .42, transform: tr(0, 6), easing: SPR }, { offset: 1, transform: T0 }], { duration: 1500 })],
  },
  idle: () => weighted([[4, ['blink']], [3, ['twitch']], [2, ['duck']], [1, ['twitch', 'blink']]]),
  run: (el) => {
    const P = 1800;
    return HL(el, [loop($(el, '.cb-peek'), wave([0, 1.6, 0, 1.6, 0], (v: number) => tr(0, v)), { duration: P }),
      loop($(el, '.cb-eyes'), wave([0, 1.4, 0, -1.4, 0], (v: number) => tr(v, -v * .55)), { duration: P * 2 }),
      loop($(el, '.cb-ear'), [[0, 0], [.72, 0], [.77, -10], [.82, 3], [.87, -6], [.94, 0], [1, 0]].map(([o, a]) => ({ offset: o, transform: `rotate(${a}deg)`, easing: 'ease-in-out' })), { duration: P })]);
  },
  hover: (el) => H(el, [anim($(el, '.cb-peek'), [{ offset: 0, transform: T0, easing: EOUT }, { offset: .15, transform: tr(0, 2.2), easing: 'cubic-bezier(.2,.7,.3,1)' }, { offset: .4, transform: tr(0, -3), easing: SPR }, { offset: 1, transform: T0 }], { duration: 1200 }),
    anim($(el, '.cb-ear'), earTwitch, { duration: 700, delay: 380 }),
    ...$$(el, '.cb-eye').map((e) => anim(e, [{ offset: 0, transform: slit(1), easing: 'ease-in' }, { offset: .45, transform: slit(.2), easing: 'ease-out' }, { offset: 1, transform: slit(1) }], { duration: 260, delay: 160 }))]),
};
