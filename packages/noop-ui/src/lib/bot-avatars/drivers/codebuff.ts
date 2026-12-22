import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, FLOW, STEP, O, $, anim, loop, weighted } from '../runtime'
import { tr, kick } from './kit-a'

// 9. Codebuff: "✦_" prompt. The underscore types out and blinks; the sparkle turns a quarter per line.
export const codebuff: Driver = {
  name: "Codebuff", palette: 'honey',
  svg: (L) => `<g class="cf-star" style="${O(L.starC)}"><path d="${L.star}"/></g><g class="cf-bar" style="${O(L.barL)}"><path d="${L.bar}"/></g>`,
  beats: {
    blink: (el) => [anim($(el, '.cf-bar'), [0, .2, .4, .6, .8, 1].map((o, i) => ({ offset: o, opacity: i % 2 ? 0 : 1, easing: STEP })), { duration: 1400 })],
    twist: (el) => [anim($(el, '.cf-star'), [{ offset: 0, transform: 'rotate(0deg) scale(1)', easing: EIO }, { offset: .35, transform: 'rotate(40deg) scale(.72)', easing: SPR }, { offset: 1, transform: 'rotate(90deg) scale(1)' }], { duration: 1200 })],
    glint: (el) => [anim($(el, '.cf-star'), kick('scale(1.22)', .22, EOUT, SPR_BOUNCE, 'scale(1)'), { duration: 900 })],
  },
  idle: () => weighted([[3, ['blink']], [3, ['twist']], [3, ['glint']]]),
  run: (el) => {
    const P = 2200, bar = [[0, .25, 1], [.1, .5, 1], [.2, .75, 1], [.3, 1, 1], [.56, 1, 0], [.68, 1, 1], [.8, 1, 0], [.92, .25, 1], [1, .25, 1]];
    return [loop($(el, '.cf-bar'), bar.map(([o, s, op]) => ({ offset: o, transform: `scale(${s},1)`, opacity: op, easing: STEP })), { duration: P }),
      loop($(el, '.cf-star'), [{ offset: 0, transform: 'rotate(0deg) scale(1)', easing: FLOW }, { offset: .5, transform: 'rotate(45deg) scale(.8)', easing: FLOW }, { offset: 1, transform: 'rotate(90deg) scale(1)' }], { duration: P })];
  },
  hover: (el, side = 1) => [anim($(el, '.cf-star'), [{ offset: 0, transform: 'rotate(0deg) scale(1)', easing: EOUT }, { offset: .3, transform: `rotate(${side * 100}deg) scale(1.18)`, easing: SPR }, { offset: 1, transform: `rotate(${side * 180}deg) scale(1)` }], { duration: 1100 }),
    anim($(el, '.cf-bar'), kick(tr(3, 0), .25, EOUT, SPR), { duration: 1000, delay: 80 })],
};
