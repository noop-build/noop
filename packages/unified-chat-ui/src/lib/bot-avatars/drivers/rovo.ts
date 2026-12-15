import { type Driver, SPR, SPR_SOFT, SPR_BOUNCE, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo, type AvatarEl } from '../runtime'
import { tr } from './kit-c'

// 8. Rovo Dev: two identical hooked halves. They part and re-dock; working = part, turn 180deg together,
//    dock (the mark is 2-fold symmetric, so every cycle ends on the official pose).
const rvHalves = (el: AvatarEl) => $$(el, '.rv-h');
const rvPart = (el: AvatarEl, a: number, dur: number, easing: string, rot = 0) => rvHalves(el).map((h, i) => { const s = i ? -1 : 1;
  return anim(h, [{ transform: `${tr(0, 0)} rotate(0deg)`, easing: EOUT }, { offset: .28, transform: `${tr(s * a, -s * a * (rot ? .6 : 0))} rotate(${s * rot}deg)`, easing }, { transform: `${tr(0, 0)} rotate(0deg)` }], { duration: dur }); });
export const rovo: Driver = {
  name: 'Rovo Dev', palette: 'violet',
  svg: (L) => `<g class="rv-turn" style="${O(L.C)}">${L.halves.map((h: Geo) => `<g class="rv-h" style="${O(h.c)}"><path d="${h.d}" fill-rule="evenodd"/></g>`).join('')}</g>`,
  beats: {
    dock: (el) => rvPart(el, 1.8, 1100, SPR),
    turn: (el) => [anim($(el, '.rv-turn'), [{ transform: 'rotate(0deg)', easing: SPR_SOFT }, { transform: 'rotate(180deg)' }], { duration: 1500 })],
  },
  idle: () => weighted([[5, ['dock']], [3, ['turn']]]),
  run: (el) => { const P = 2800; return [
    ...rvHalves(el).map((h, i) => { const s = i ? -1 : 1; return loop(h, [{ offset: 0, transform: tr(0, 0), easing: EOUT }, { offset: .16, transform: tr(s * 3.2, 0) }, { offset: .74, transform: tr(s * 3.2, 0), easing: EIO }, { offset: 1, transform: tr(0, 0) }], { duration: P }); }),
    loop($(el, '.rv-turn'), [{ offset: 0, transform: 'rotate(0deg)' }, { offset: .1, transform: 'rotate(0deg)', easing: 'cubic-bezier(.5,0,.5,1)' }, { offset: .82, transform: 'rotate(180deg)' }, { offset: 1, transform: 'rotate(180deg)' }], { duration: P })]; },
  hover: (el) => rvPart(el, 4, 1100, SPR_BOUNCE, 9),
};
