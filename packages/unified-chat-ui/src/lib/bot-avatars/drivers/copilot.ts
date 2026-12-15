import { type Driver, SPR_BOUNCE, EIO, EOUT, sign, O, $, $$, anim, loop, weighted, blinkF, type Geo } from '../runtime'
import { LOGOS } from '../geometry'

// Clip paths are per instance (suffix `u`) so several avatars can share a page.
const clip = (id: string, d: string, evenodd = false) => `<clipPath id="${id}"${evenodd ? ' clip-rule="evenodd"' : ''}><path d="${d}"${evenodd ? ' clip-rule="evenodd"' : ''}/></clipPath>`
// 7. GitHub Copilot: a face. Eye pills blink and read; head tilts; glint slides over the goggle lenses.
export const copilot: Driver = {
  svg: (L, u) => `<defs>${clip(`cplens-${u}`, L.lenses)}</defs><g class="cp-head" style="${O(L.base)}"><path d="${L.head}" fill-rule="evenodd"/>
    <g clip-path="url(#cplens-${u})"><path class="cp-glint" d="M${L.lensBox[0][0] - 12} ${L.lensBox[1][1] + 2}l8 -20h5l-8 20z" fill="#fff" opacity="0"/></g>
    <g class="cp-eyes">${L.eyes.map((d: Geo, i: number) => `<path class="cp-eye" d="${d}" style="${O(L.ec[i])}"/>`).join('')}</g></g>`,
  beats: {
    blink: (el) => { const n = Math.random() < .3 ? 2 : 1; return $$(el, '.cp-eye').map((e) => anim(e, blinkF, { duration: 220, iterations: n, endDelay: 0 })); },
    tilt: (el) => { const s = sign(); return [anim($(el, '.cp-head'), [{ transform: 'rotate(0deg)' }, { offset: .35, transform: `rotate(${s * 6}deg)` }, { offset: .55, transform: `rotate(${s * 6}deg)` }, { transform: 'rotate(0deg)' }], { duration: 1600, easing: EIO })]; },
    glint: (el) => [anim($(el, '.cp-glint'), [{ opacity: .55, transform: 'translate(0px,0)' }, { opacity: .55, transform: `translate(${LOGOS.copilot.lensBox[1][0] - LOGOS.copilot.lensBox[0][0] + 22}px,0)` }], { duration: 1100, easing: 'cubic-bezier(.4,0,.25,1)' })],
  },
  idle: () => weighted([[5, ['blink']], [2, ['tilt']], [3, ['glint']]]),
  run: (el) => [
    loop($(el, '.cp-eyes'), [{ transform: 'translate(-3.4px,0)', easing: EIO }, { offset: .78, transform: 'translate(3.4px,0)', easing: EIO }, { transform: 'translate(-3.4px,0)' }], { duration: 1500 }),
    ...$$(el, '.cp-eye').map((e) => loop(e, [{ offset: 0, transform: 'scale(1,1)' }, { offset: .9, transform: 'scale(1,1)', easing: 'ease-in' }, { offset: .935, transform: 'scale(1,.1)', easing: 'ease-out' }, { offset: .97, transform: 'scale(1,1)' }, { transform: 'scale(1,1)' }], { duration: 6000 })),
  ],
  hover: (el) => [
    anim($(el, '.cp-head'), [{ transform: 'translate(0,0) scale(1,1)', easing: EOUT }, { offset: .14, transform: 'translate(0px,1px) scale(1.05,.94)', easing: EOUT }, { offset: .38, transform: 'translate(0px,-6px) scale(.98,1.03)', easing: SPR_BOUNCE }, { transform: 'translate(0px,0) scale(1,1)' }], { duration: 1100 }),
    ...$$(el, '.cp-eye').map((e) => anim(e, blinkF, { duration: 240, delay: 120 })),
  ],
};
