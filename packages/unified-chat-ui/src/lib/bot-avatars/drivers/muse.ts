import { type Driver, SPR, SPR_SOFT, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo, type AvatarEl } from '../runtime'
import { tr, hold, holdLoop, cp } from './kit-c'

// 1. Muse Code: a handwritten "m". Ends flick like a pen flourish, the script leans, and while working
//    an ink wave travels along the stroke (16 thin bands, shown only while waving).
const sinF = (A: number, n = 16) => Array.from({ length: n + 1 }, (_, k) => ({ offset: k / n, transform: tr(0, -A * Math.sin((2 * Math.PI * k) / n)) }));
const museWave = (el: AvatarEl, A: number, dur: number, stagger: number) => { const bands = $$(el, '.mu-b'), total = dur + stagger * bands.length;
  return [hold($(el, '.mu-st'), 'opacity', 0, { duration: total }), hold($(el, '.mu-bands'), 'opacity', 1, { duration: total }),
    ...bands.map((b, i) => anim(b, [{ transform: tr(0, 0), easing: EIO }, { offset: .4, transform: tr(0, -A), easing: EIO }, { offset: .75, transform: tr(0, A * .25), easing: EIO }, { transform: tr(0, 0) }], { duration: dur, delay: i * stagger }))]; };
export const muse: Driver = {
  name: 'Muse Code', palette: 'sky',
  svg: (L, u) => `<defs>${cp('mub' + u, L.body)}${cp('muh' + u, L.hook)}${cp('mut' + u, L.tail)}${L.bands.map((b: Geo, i: number) => cp(`mu${u}_${i}`, b.clip)).join('')}</defs>
    <g class="mu-lean" style="${O(L.base)}"><g class="mu-st"><path d="${L.d}" clip-path="url(#mub${u})"/>
    <g class="mu-hook" style="${O(L.hookP)}"><path d="${L.d}" clip-path="url(#muh${u})"/></g>
    <g class="mu-tail" style="${O(L.tailP)}"><path d="${L.d}" clip-path="url(#mut${u})"/></g></g>
    <g class="mu-bands" opacity="0">${L.bands.map((b: Geo, i: number) => `<g class="mu-b"><path d="${L.d}" clip-path="url(#mu${u}_${i})"/></g>`).join('')}</g></g>`,
  beats: {
    flourish: (el) => [
      anim($(el, '.mu-hook'), [{ transform: 'rotate(0deg)', easing: EOUT }, { offset: .3, transform: 'rotate(11deg)', easing: SPR }, { transform: 'rotate(0deg)' }], { duration: 1100 }),
      anim($(el, '.mu-tail'), [{ transform: 'rotate(0deg)', easing: EOUT }, { offset: .3, transform: 'rotate(-13deg)', easing: SPR }, { transform: 'rotate(0deg)' }], { duration: 1100, delay: 240 })],
    lean: (el) => [anim($(el, '.mu-lean'), [{ transform: 'skewX(0deg)', easing: EIO }, { offset: .35, transform: 'skewX(-10deg)', easing: SPR_SOFT }, { transform: 'skewX(0deg)' }], { duration: 1700 })],
    ink: (el) => museWave(el, 2.2, 700, 22),
  },
  idle: () => weighted([[4, ['flourish']], [3, ['lean']], [3, ['ink']]]),
  run: (el) => [holdLoop($(el, '.mu-st'), 'opacity', 0), holdLoop($(el, '.mu-bands'), 'opacity', 1),
    ...$$(el, '.mu-b').map((b, i, all) => loop(b, sinF(1.7, 24), { duration: 1500, delay: ((i / all.length) * 1.25 - 2) * 1500 })),
    loop($(el, '.mu-lean'), [{ transform: 'skewX(0deg)' }, { offset: .5, transform: 'skewX(-6deg)' }, { transform: 'skewX(0deg)' }], { duration: 3000, easing: EIO })],
  hover: (el) => [...museWave(el, 3.4, 620, 13),
    anim($(el, '.mu-lean'), [{ transform: 'skewX(0deg)', easing: EOUT }, { offset: .25, transform: 'skewX(-12deg)', easing: SPR }, { transform: 'skewX(0deg)' }], { duration: 1000 })],
};
