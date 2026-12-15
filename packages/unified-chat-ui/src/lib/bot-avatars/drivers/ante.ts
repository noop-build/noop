import { type Driver, SPR, SPR_SOFT, EIO, EOUT, sign, O, $, anim, loop, weighted } from '../runtime'
import { LOGOS } from '../geometry'
import { kick } from './kit-a'

// 3. Ante: the chip under the arrowhead is a coin — it flips, hops into the notch and lands; the body leans.
const chipT = (x: number, y: number, sx = 1, sy = 1) => `translate(${x}px,${y}px) scale(${sx},${sy})`;
export const ante: Driver = {
  name: "Ante", palette: 'tangerine',
  svg: (L) => `<g class="an-all" style="${O(L.base)}"><g class="an-body" style="${O(L.base)}"><path d="${L.body}"/></g><g class="an-chip" style="${O(L.chipC)}"><path d="${L.chip}"/></g></g>`,
  beats: {
    flip: (el) => [anim($(el, '.an-chip'), [{ offset: 0, transform: chipT(0, 0), easing: EOUT }, { offset: .4, transform: chipT(0, -3.6, -1), easing: 'cubic-bezier(.5,0,.75,.4)' }, { offset: .72, transform: chipT(0, 0, 1), easing: EOUT }, { offset: .82, transform: chipT(0, .4, 1.1, .88), easing: SPR }, { offset: 1, transform: chipT(0, 0) }], { duration: 1000 })],
    nod: (el) => { const s = sign(); return [anim($(el, '.an-all'), [{ offset: 0, transform: 'rotate(0deg)', easing: EIO }, { offset: .35, transform: `rotate(${s * 6}deg)` }, { offset: .5, transform: `rotate(${s * 6}deg)`, easing: SPR_SOFT }, { offset: 1, transform: 'rotate(0deg)' }], { duration: 1600 })]; },
  },
  idle: () => weighted([[5, ['flip']], [3, ['nod']], [1, ['nod', 'flip']]]),
  run: (el) => {
    const P = 1100, h = LOGOS.ante.hop;
    return [loop($(el, '.an-chip'), [{ offset: 0, transform: chipT(0, 0), easing: 'cubic-bezier(.2,.6,.35,1)' }, { offset: .36, transform: chipT(0, -h, -1), easing: 'cubic-bezier(.55,0,.8,.45)' }, { offset: .68, transform: chipT(0, 0, 1), easing: EOUT }, { offset: .78, transform: chipT(0, .5, 1.12, .86), easing: EOUT }, { offset: .92, transform: chipT(0, 0) }, { offset: 1, transform: chipT(0, 0) }], { duration: P }),
      loop($(el, '.an-body'), [[0, 1, 1], [.06, 1.015, .975], [.22, 1, 1], [.68, 1, 1], [.75, 1.02, .97], [.92, 1, 1], [1, 1, 1]].map(([o, x, y]) => ({ offset: o, transform: `scale(${x},${y})`, easing: EIO })), { duration: P })];
  },
  hover: (el, side = 1) => [anim($(el, '.an-all'), kick(`rotate(${side * 8}deg)`, .3, EOUT, SPR, 'rotate(0deg)'), { duration: 1200 }),
    anim($(el, '.an-chip'), [{ offset: 0, transform: chipT(0, 0), easing: EOUT }, { offset: .35, transform: chipT(side * 3, -2.6, -1), easing: SPR }, { offset: 1, transform: chipT(0, 0) }], { duration: 1200, delay: 60 })],
};
