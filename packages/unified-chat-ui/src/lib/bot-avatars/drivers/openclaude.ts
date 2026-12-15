import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo, type AvatarEl } from '../runtime'
import { LOGOS } from '../geometry'
import { tr, cp } from './kit-c'

// 3. OpenClaude: a block "O" made of blocks. Blocks ripple outward round the ring (loading chase),
//    the sides squeeze in, and on hover the O opens like a clam (top half lifts, bottom half drops).
const oclPieces = (el: AvatarEl) => $$(el, '.ocl-p').sort((a, b) => Number(a.dataset.i) - Number(b.dataset.i));
const oclPulse = (el: AvatarEl, A: number, dur: number, stagger: number) => { const L = LOGOS.openclaude; return oclPieces(el).map((p, i) => { const [dx, dy] = L.pieces[i].dir;
  return anim(p, [{ transform: tr(0, 0), easing: EOUT }, { offset: .3, transform: tr(dx * A, dy * A), easing: SPR }, { transform: tr(0, 0) }], { duration: dur, delay: i * stagger }); }); };
export const openclaude: Driver = {
  name: 'OpenClaude', palette: 'tangerine',
  svg: (L, u) => `<defs>${L.pieces.map((p: Geo, i: number) => cp(`ocl${u}_${i}`, p.clip)).join('')}</defs><g class="ocl-all" style="${O(L.C)}">
    ${['top', 'mid', 'bot'].map((g) => `<g class="ocl-${g}">${L.pieces.map((p: Geo, i: number) => p.grp !== g ? '' : `<g class="ocl-p" data-i="${i}"><path d="${L.d}" fill-rule="evenodd" clip-path="url(#ocl${u}_${i})"/></g>`).join('')}</g>`).join('')}</g>`,
  beats: {
    ripple: (el) => oclPulse(el, 1.8, 760, 55),
    squeeze: (el) => { const L = LOGOS.openclaude; return oclPieces(el).filter((_, i) => L.pieces[i].dir[0]).map((p) => { const i = Number(p.dataset.i), dx = -L.pieces[i].dir[0] * 1.9;
      return anim(p, [{ transform: tr(0, 0), easing: EIO }, { offset: .3, transform: tr(dx, 0), easing: SPR_BOUNCE }, { transform: tr(0, 0) }], { duration: 1100 }); }); },
  },
  idle: () => weighted([[5, ['ripple']], [4, ['squeeze']]]),
  run: (el) => { const L = LOGOS.openclaude, P = 1300; return oclPieces(el).map((p, i) => { const [dx, dy] = L.pieces[i].dir;
    return loop(p, [{ offset: 0, transform: tr(0, 0), easing: EOUT }, { offset: .12, transform: tr(dx * 2.2, dy * 2.2), easing: EIO }, { offset: .4, transform: tr(0, 0) }, { offset: 1, transform: tr(0, 0) }], { duration: P, delay: (i / 12 - 1) * P }); }); },
  hover: (el) => [
    anim($(el, '.ocl-top'), [{ transform: tr(0, 0), easing: EOUT }, { offset: .25, transform: tr(0, -5), easing: SPR_BOUNCE }, { transform: tr(0, 0) }], { duration: 1100 }),
    anim($(el, '.ocl-bot'), [{ transform: tr(0, 0), easing: EOUT }, { offset: .25, transform: tr(0, 5), easing: SPR_BOUNCE }, { transform: tr(0, 0) }], { duration: 1100 })],
};
