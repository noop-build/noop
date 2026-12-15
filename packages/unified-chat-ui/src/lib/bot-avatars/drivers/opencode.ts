import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, anim, loop, weighted } from '../runtime'

// 6. OpenCode: the well (mask hole) breathes; the official inner block fills and drains like progress.
export const opencode: Driver = {
  svg: (L, u) => { const [x, y, w, h] = L.well, [bx, by, bw, bh] = L.block; return `<mask id="m${u}" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><rect width="100" height="100" fill="#fff"/>
    <rect class="oc-well" x="${x}" y="${y}" width="${w}" height="${h}" fill="#000" style="${O(L.wc)}"/></mask>
    <g class="oc-squash" style="${O(L.base)}"><path d="${L.outer}" mask="url(#m${u})"/>
    <g class="oc-wellg" style="${O(L.wc)}"><rect class="oc-block" x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="currentColor" opacity=".36" style="${O(L.blockBase)}"/></g></g>`; },
  beats: {
    breathe: (el) => ['.oc-well', '.oc-wellg'].map((s) => anim($(el, s), [{ transform: 'scale(1)' }, { offset: .45, transform: 'scale(1.12)' }, { transform: 'scale(1)' }], { duration: 2600, easing: EIO })),
    bob: (el) => [anim($(el, '.oc-block'), [{ transform: 'scale(1,1)', easing: EOUT }, { offset: .3, transform: 'scale(1,1.22)', easing: SPR }, { transform: 'scale(1,1)' }], { duration: 1200 })],
  },
  idle: () => weighted([[7, ['breathe']], [3, ['bob']]]),
  run: (el) => [loop($(el, '.oc-block'), [{ transform: 'scale(1,0)' }, { offset: .5, transform: 'scale(1,1.5)' }, { transform: 'scale(1,0)' }], { duration: 2800, easing: EIO, iterationStart: .3 })],
  hover: (el) => [anim($(el, '.oc-squash'), [{ transform: 'scale(1,1)', easing: EOUT }, { offset: .18, transform: 'scale(1.12,.86)', easing: SPR_BOUNCE }, { transform: 'scale(1,1)' }], { duration: 1000 })],
};
