import { type Driver, SPR, SPR_SOFT, EIO, EOUT, sign, O, $, anim, loop, weighted } from '../runtime'
import { tr, SINE, kick, wave, ef, T0 } from './kit-a'

// 4. Antigravity: the arch levitates. It lifts off a faint landing pad, its feet dangle, it floats back down.
export const antigravity: Driver = {
  name: "Antigravity", palette: 'sky',
  svg: (L) => `<ellipse class="ag-sh" cx="${L.sh[0]}" cy="${L.sh[1]}" rx="${(L.w * .3).toFixed(2)}" ry="1.5" opacity="0" style="${O(L.sh)}"/>
    <g class="ag-lift" style="${O(L.base)}"><g class="ag-sway" style="${O(L.top)}"><path d="${L.d}" ${ef}/></g></g>`,
  beats: {
    float: (el) => [anim($(el, '.ag-lift'), [{ offset: 0, transform: T0, easing: EIO }, { offset: .45, transform: tr(0, -3.4) }, { offset: .52, transform: tr(0, -3.4), easing: SPR_SOFT }, { offset: 1, transform: T0 }], { duration: 2400 }),
      anim($(el, '.ag-sh'), [{ offset: 0, opacity: 0, transform: 'scale(1)', easing: EIO }, { offset: .42, opacity: .28, transform: 'scale(.72)' }, { offset: .58, opacity: .28, transform: 'scale(.72)', easing: EIO }, { offset: 1, opacity: 0, transform: 'scale(1)' }], { duration: 2400 })],
    stretch: (el) => [anim($(el, '.ag-lift'), kick('scale(.95,1.07)', .28, EOUT, SPR, 'scale(1,1)'), { duration: 1200 })],
    dangle: (el) => [anim($(el, '.ag-sway'), kick(`skewX(${sign() * 6}deg)`, .25, EOUT, SPR_SOFT, 'skewX(0deg)'), { duration: 1500 })],
  },
  idle: () => weighted([[4, ['float']], [3, ['stretch']], [3, ['dangle']]]),
  run: (el) => {
    const P = 1500;
    return [loop($(el, '.ag-lift'), wave([0, -4, 0], (v: number) => tr(0, v)), { duration: P }),
      loop($(el, '.ag-sway'), wave([0, 3, 0, -3, 0], (v: number) => `skewX(${v}deg)`), { duration: P * 2 }),
      loop($(el, '.ag-sh'), [[0, .3, 1], [.5, .14, .72], [1, .3, 1]].map(([o, op, s]) => ({ offset: o, opacity: op, transform: `scale(${s})`, easing: SINE })), { duration: P })];
  },
  hover: (el, side = 1) => [
    anim($(el, '.ag-lift'), [{ offset: 0, transform: 'translate(0px,0px) scale(1,1)', easing: EOUT }, { offset: .12, transform: 'translate(0px,1.2px) scale(1.06,.93)', easing: 'cubic-bezier(.2,.7,.3,1)' }, { offset: .4, transform: 'translate(0px,-8px) scale(.97,1.04)', easing: EIO },
      { offset: .62, transform: 'translate(0px,-7.2px) scale(1,1)', easing: 'cubic-bezier(.55,0,.85,.5)' }, { offset: .8, transform: 'translate(0px,.8px) scale(1.06,.93)', easing: SPR }, { offset: 1, transform: 'translate(0px,0px) scale(1,1)' }], { duration: 1400 }),
    anim($(el, '.ag-sway'), [{ offset: 0, transform: 'skewX(0deg)', easing: EIO }, { offset: .4, transform: `skewX(${side * 4}deg)` }, { offset: .62, transform: `skewX(${side * -2}deg)`, easing: SPR_SOFT }, { offset: 1, transform: 'skewX(0deg)' }], { duration: 1400 }),
    anim($(el, '.ag-sh'), [[0, 0, 1], [.12, .3, 1.05], [.4, .12, .55], [.62, .14, .6], [.8, .3, 1.05], [1, 0, 1]].map(([o, op, s]) => ({ offset: o, opacity: op, transform: `scale(${s})`, easing: EIO })), { duration: 1400 }),
  ],
};
