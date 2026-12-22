import { type Driver, SPR, SPR_SOFT, SPR_BOUNCE, EIO, EOUT, sign, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { tr, H, HL, kick, wave, ef, T0 } from './kit-a'

// 7. Cline: robot head. The antenna ball pings, the eye slots look around and squint; working = eyes see-saw.
export const cline: Driver = {
  name: "Cline", palette: 'teal',
  svg: (L, u) => `<mask id="cn-${u}" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><rect width="100" height="100" fill="#fff"/>
    ${L.eyes.map((d: Geo, i: number) => `<path class="cn-eye" d="${d}" fill="#000" style="${O(L.ec[i])}"/>`).join('')}</mask>
    <g class="cn-head" style="${O(L.base)}"><g class="ga-base"><path d="${L.outline} ${L.eyes.join(' ')}" ${ef}/></g><g class="ga-parts" opacity="0"><path d="${L.outline}" mask="url(#cn-${u})"/></g><g class="cn-ant" style="${O(L.antC)}"><path d="${L.ant}"/></g></g>`,
  beats: {
    ping: (el) => [anim($(el, '.cn-ant'), kick(tr(0, -3.4), .22, 'cubic-bezier(.2,.7,.3,1)', SPR_BOUNCE), { duration: 1000 })],
    look: (el) => { const s = sign(); return H(el, $$(el, '.cn-eye').map((e) => anim(e, [{ offset: 0, transform: T0, easing: EIO }, { offset: .25, transform: tr(s * 2.2, 0) }, { offset: .5, transform: tr(s * 2.2, 0), easing: SPR_SOFT }, { offset: 1, transform: T0 }], { duration: 1400 }))); },
    squint: (el) => H(el, $$(el, '.cn-eye').map((e) => anim(e, [{ offset: 0, transform: 'scale(1,1)', easing: EOUT }, { offset: .3, transform: 'scale(1.05,.42)' }, { offset: .5, transform: 'scale(1.05,.42)', easing: SPR }, { offset: 1, transform: 'scale(1,1)' }], { duration: 1100 }))),
  },
  idle: () => weighted([[3, ['ping']], [4, ['look']], [2, ['squint']], [1, ['ping', 'look']]]),
  run: (el) => {
    const P = 1400;
    return HL(el, [...$$(el, '.cn-eye').map((e, i) => loop(e, wave([0, -1.8, 0, 1.8, 0], (v: number) => tr(0, v)), { duration: P, delay: -P + i * P / 2 })),
      loop($(el, '.cn-ant'), [{ offset: 0, transform: T0, easing: 'cubic-bezier(.2,.7,.3,1)' }, { offset: .4, transform: tr(0, -2.6), easing: 'cubic-bezier(.6,0,.8,.4)' }, { offset: .8, transform: T0 }, { offset: 1, transform: T0 }], { duration: P / 2 })]);
  },
  hover: (el, side = 1) => H(el, [anim($(el, '.cn-head'), kick(`rotate(${side * -9}deg)`, .3, EOUT, SPR, 'rotate(0deg)'), { duration: 1200 }),
    anim($(el, '.cn-ant'), kick(tr(0, -3.4), .22, 'cubic-bezier(.2,.7,.3,1)', SPR_BOUNCE), { duration: 1000, delay: 120 }),
    ...$$(el, '.cn-eye').map((e) => anim(e, [{ offset: 0, transform: 'scale(1,1)', easing: EOUT }, { offset: .25, transform: 'scale(1.05,.42)' }, { offset: .6, transform: 'scale(1.05,.42)', easing: SPR }, { offset: 1, transform: 'scale(1,1)' }], { duration: 1100 }))]),
};
