import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, anim, loop, weighted, type AvatarEl } from '../runtime'
import { LOGOS } from '../geometry'
import { tr, cp } from './kit-c'

// 5/6. Qoder (and Qoder CN, same mark): two interlocking loops. The front loop (crescent wall + Q tail)
//      slides out along the mark's iso axis and docks back; the leaf-shaped hole winks shut.
const qoderDriver = (id: string, name: string, palette: string): Driver => {
  const G = () => LOGOS[id];
  const slide = (el: AvatarEl, f: number, b: number, dur: number, easing = SPR) => { const [dx, dy] = G().dir; return [
    anim($(el, '.qd-front'), [{ transform: tr(0, 0), easing: EOUT }, { offset: .28, transform: tr(dx * f, dy * f), easing }, { transform: tr(0, 0) }], { duration: dur }),
    anim($(el, '.qd-back'), [{ transform: tr(0, 0), easing: EOUT }, { offset: .28, transform: tr(-dx * b, -dy * b), easing }, { transform: tr(0, 0) }], { duration: dur })]; };
  const wink = (el: AvatarEl, dur = 520, delay = 0) => [anim($(el, '.qd-leaf'), [{ opacity: 1, transform: 'scale(0)', easing: 'ease-in' }, { offset: .45, opacity: 1, transform: 'scale(1.05)', easing: 'ease-out' }, { opacity: 1, transform: 'scale(0)' }], { duration: dur, delay })];
  return {
    name, palette,
    svg: (L, u) => `<defs>${cp('qdf' + u, L.front)}${cp('qdb' + u, L.back)}</defs><g class="qd-all" style="${O(L.C)}">
      <g class="qd-back"><path d="${L.d}" fill-rule="evenodd" clip-path="url(#qdb${u})"/></g>
      <g class="qd-front"><path d="${L.d}" fill-rule="evenodd" clip-path="url(#qdf${u})"/><path class="qd-leaf" d="${L.leaf}" opacity="0" style="${O(L.leafC)}"/></g></g>`,
    beats: {
      wink: (el) => wink(el, 560),
      nudge: (el) => slide(el, 2, .8, 1200),
    },
    idle: () => weighted([[5, ['wink']], [4, ['nudge']], [1, ['nudge', 'wink']]]),
    run: (el) => { const P = 1700, [dx, dy] = G().dir; return [
      loop($(el, '.qd-front'), [{ transform: tr(0, 0), easing: EIO }, { offset: .5, transform: tr(dx * 3.6, dy * 3.6), easing: EIO }, { transform: tr(0, 0) }], { duration: P }),
      loop($(el, '.qd-back'), [{ transform: tr(0, 0), easing: EIO }, { offset: .5, transform: tr(-dx * 1.4, -dy * 1.4), easing: EIO }, { transform: tr(0, 0) }], { duration: P }),
      loop($(el, '.qd-leaf'), [{ offset: 0, opacity: 1, transform: 'scale(0)' }, { offset: .42, opacity: 1, transform: 'scale(0)', easing: 'ease-in' }, { offset: .5, opacity: 1, transform: 'scale(1.05)', easing: 'ease-out' }, { offset: .58, opacity: 1, transform: 'scale(0)' }, { offset: 1, opacity: 1, transform: 'scale(0)' }], { duration: P * 2 })]; },
    hover: (el) => [...slide(el, 5, 2, 1100, SPR_BOUNCE), ...wink(el, 480, 120)],
  };
};

export const qoder = qoderDriver('qoder', 'Qoder', 'lime')
export const qoderCn = qoderDriver('qoder-cn', 'Qoder CN', 'orchid')
