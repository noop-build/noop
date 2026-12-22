import { type Driver, SPR_SOFT, SPR_BOUNCE, EIO, EOUT, O, $, $$, anim, loop, weighted } from '../runtime'
import { LOGOS } from '../geometry'
import { msk, tr } from './kit-b'

// Jcode: a ring. It turns edge-on like a torus, its hole breathes; running, it becomes a spinner with a sweeping arc.
export const jcode: Driver = {
  name: 'Jcode', palette: 'teal',
  svg: (L, u) => `<defs>${msk(`b${u}m`, `<path class="jc-hole" d="${L.hole}" fill="#000" style="${O(L.C)}"/><path class="jc-arc" d="${L.arc}" fill="#000" opacity="0" style="${O(L.C)}"/>`)}</defs>
    <g class="jc-ring" style="${O(L.C)}"><path d="${L.disc}" mask="url(#b${u}m)"/></g>
    ${Array.from({ length: 12 }, (_, i) => { const a = i * Math.PI / 6, r = (L.ro + L.ri) / 2, x = L.C[0] + r * Math.cos(a), y = L.C[1] + r * Math.sin(a); return `<circle class="jc-d" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3" opacity="0" style="${O([+x.toFixed(2), +y.toFixed(2)])}"/>`; }).join('')}`,
  beats: {
    breathe: (el) => [anim($(el, '.jc-hole'), [{ transform: 'scale(1)' }, { offset: .45, transform: 'scale(1.16)' }, { transform: 'scale(1)' }], { duration: 2200, easing: EIO })],
    turn: (el) => [anim($(el, '.jc-ring'), [{ transform: 'scale(1,1)', easing: 'cubic-bezier(.5,0,.75,0)' }, { offset: .42, transform: 'scale(.06,1)', easing: 'cubic-bezier(.25,1,.5,1)' }, { offset: .7, transform: 'scale(1.04,1)', easing: SPR_SOFT }, { transform: 'scale(1,1)' }], { duration: 1300 })],
  },
  idle: () => weighted([[5, ['breathe']], [4, ['turn']]]),
  run: (el) => [
    loop($(el, '.jc-arc'), [{ opacity: .62, transform: 'rotate(0deg)' }, { opacity: .62, transform: 'rotate(360deg)' }], { duration: 1300, easing: 'cubic-bezier(.45,.05,.55,.95)' }),
    loop($(el, '.jc-hole'), [{ transform: 'scale(1)' }, { offset: .5, transform: 'scale(1.07)' }, { transform: 'scale(1)' }], { duration: 1300, easing: EIO }),
  ],
  hover: (el) => {
    const L = LOGOS.jcode, out = [anim($(el, '.jc-ring'), [{ transform: 'scale(1,1)', easing: EOUT }, { offset: .2, transform: 'scale(1.08,1.08)', easing: SPR_BOUNCE }, { transform: 'scale(1,1)' }], { duration: 1100 }),
      anim($(el, '.jc-hole'), [{ transform: 'scale(1)', easing: EOUT }, { offset: .2, transform: 'scale(.8)', easing: SPR_BOUNCE }, { transform: 'scale(1)' }], { duration: 1100 })];
    $$(el, '.jc-d').forEach((d, i) => { const a = i * Math.PI / 6, k = 15; out.push(anim(d, [{ opacity: 0, transform: tr(0, 0) + ' scale(1)' }, { offset: .12, opacity: 1, transform: tr(Math.cos(a) * 2, Math.sin(a) * 2) + ' scale(1)', easing: 'cubic-bezier(.1,.6,.3,1)' }, { opacity: 0, transform: tr(Math.cos(a) * k, Math.sin(a) * k) + ' scale(.3)' }], { duration: 850, delay: 60 })); });
    return out;
  },
};
