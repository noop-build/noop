import { type Driver, SPR, SPR_SOFT, SPR_BOUNCE, EIO, EOUT, pick, sign, O, $, $$, anim, loop, weighted, type Geo, type AvatarEl } from '../runtime'
import { tr } from './kit-c'

// 9. TRAE: a terminal face. The diamond eyes look across the screen and spin in 90deg steps (a diamond
//    turned 90deg is itself again); hover: eyes widen toward the pointer and the frame pops.
const trEyes = (el: AvatarEl) => $$(el, '.tr-e');
export const trae: Driver = {
  name: 'TRAE', palette: 'mint',
  svg: (L) => `<g class="tr-pop" style="${O(L.C)}"><path d="${L.frame}" fill-rule="evenodd"/><g class="tr-look">
    ${L.eyes.map((d: Geo, i: number) => `<g class="tr-e" style="${O(L.ec[i])}"><path d="${d}"/></g>`).join('')}</g></g>`,
  beats: {
    look: (el) => { const s = sign() * 4.2; return [anim($(el, '.tr-look'), [{ transform: tr(0, 0), easing: EIO }, { offset: .2, transform: tr(s, 0) }, { offset: .32, transform: tr(s, 0), easing: EIO }, { offset: .55, transform: tr(-s, 0) }, { offset: .66, transform: tr(-s, 0), easing: SPR_SOFT }, { transform: tr(0, 0) }], { duration: 2000 })]; },
    spin: (el) => { const e = pick(trEyes(el)); return [anim(e, [{ transform: 'rotate(0deg) scale(1)', easing: SPR }, { offset: .7, transform: 'rotate(90deg) scale(1)' }, { transform: 'rotate(90deg) scale(1)' }], { duration: 900 })]; },
  },
  idle: () => weighted([[4, ['look']], [5, ['spin']]]),
  run: (el) => { const P = 1200; return [
    ...trEyes(el).map((e, i) => loop(e, [{ offset: 0, transform: 'rotate(0deg) scale(1)', easing: EOUT }, { offset: .12, transform: 'rotate(30deg) scale(1.18)', easing: SPR }, { offset: .5, transform: 'rotate(90deg) scale(1)' }, { offset: 1, transform: 'rotate(90deg) scale(1)' }], { duration: P, delay: i * P / 2 - P })),
    loop($(el, '.tr-look'), [{ transform: tr(-1.6, 0), easing: EIO }, { offset: .5, transform: tr(1.6, 0), easing: EIO }, { transform: tr(-1.6, 0) }], { duration: P * 2 })]; },
  hover: (el, side = 1) => [
    anim($(el, '.tr-look'), [{ transform: tr(0, 0), easing: EOUT }, { offset: .25, transform: tr(side * 3.6, -1), easing: SPR }, { transform: tr(0, 0) }], { duration: 1100 }),
    ...trEyes(el).map((e, i) => anim(e, [{ transform: 'rotate(0deg) scale(1)', easing: EOUT }, { offset: .25, transform: 'rotate(45deg) scale(1.38)', easing: SPR_BOUNCE }, { transform: 'rotate(90deg) scale(1)' }], { duration: 1100, delay: i * 70 })),
    anim($(el, '.tr-pop'), [{ transform: 'scale(1)', easing: EOUT }, { offset: .18, transform: 'scale(.94)', easing: SPR_BOUNCE }, { transform: 'scale(1)' }], { duration: 1000 })],
};
