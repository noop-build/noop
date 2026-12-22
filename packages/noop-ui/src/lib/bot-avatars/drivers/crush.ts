import { type Driver, SPR, SPR_SOFT, EIO, EOUT, O, $, anim, loop, weighted, type AvatarEl } from '../runtime'

// 11. Crush: monogram "C" (no official vector exists). The C is a mouth: it chomps, and squashes when
//     crushed; working = steady chomping with a small bob.
const crJaws = (el: AvatarEl, frames: Array<[number, number, string?]>, opts: KeyframeAnimationOptions) => [anim($(el, '.cr-up'), frames.map(([o, a, e]) => ({ offset: o, transform: `rotate(${a}deg)`, ...(e ? { easing: e } : {}) })), opts),
  anim($(el, '.cr-lo'), frames.map(([o, a, e]) => ({ offset: o, transform: `rotate(${-a}deg)`, ...(e ? { easing: e } : {}) })), opts)];
const crSquash = (el: AvatarEl, x: number, y: number, dur: number) => anim($(el, '.cr-sq'), [{ transform: 'scale(1,1)', easing: EOUT }, { offset: .2, transform: `scale(${x},${y})`, easing: EIO }, { offset: .42, transform: `scale(${(1 - (x - 1) * .4).toFixed(3)},${(1 - (y - 1) * .4).toFixed(3)})`, easing: SPR }, { transform: 'scale(1,1)' }], { duration: dur });
export const crush: Driver = {
  name: 'Crush', palette: 'orchid',
  svg: (L) => `<g class="cr-sq" style="${O(L.base)}"><g class="cr-up" style="${O(L.hinge)}"><path d="${L.up}"/></g><g class="cr-lo" style="${O(L.hinge)}"><path d="${L.lo}"/></g></g>`,
  beats: {
    chomp: (el) => crJaws(el, [[0, 0, EIO], [.18, 8, EIO], [.36, -4, EIO], [.54, 8, EOUT], [.72, -3, SPR_SOFT], [1, 0]], { duration: 1200 }),
    squish: (el) => [crSquash(el, 1.1, .88, 1100)],
  },
  idle: () => weighted([[5, ['chomp']], [4, ['squish']]]),
  run: (el) => { const P = 640; return [
    ...crJaws(el, [[0, -5, EIO], [.5, 8, EIO], [1, -5]], { duration: P, iterations: Infinity }),
    loop($(el, '.cr-sq'), [{ transform: 'translate(0px,0px) scale(1,1)', easing: EIO }, { offset: .5, transform: 'translate(0px,0px) scale(1.04,.95)', easing: EIO }, { transform: 'translate(0px,0px) scale(1,1)' }], { duration: P, delay: -P * .5 })]; },
  hover: (el) => [crSquash(el, 1.13, .86, 1100), ...crJaws(el, [[0, 0, EOUT], [.2, 9, EIO], [.45, -8, SPR], [1, 0]], { duration: 1100 })],
};
