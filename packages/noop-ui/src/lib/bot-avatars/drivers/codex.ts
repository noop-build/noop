import { type Driver, SPR, EIO, EOUT, STEP, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'

// Clip paths are per instance (suffix `u`) so several avatars can share a page.
const clip = (id: string, d: string, evenodd = false) => `<clipPath id="${id}"${evenodd ? ' clip-rule="evenodd"' : ''}><path d="${d}"${evenodd ? ' clip-rule="evenodd"' : ''}/></clipPath>`
// 1. Codex: while running the silhouette turns under a static ">_" mask; a bulge travels round the lobes.
export const codex: Driver = {
  svg: (L, u) => `<defs>${L.wedges.map((d: string, i: number) => clip(`cxw${i}-${u}`, d)).join('')}</defs><mask id="m${u}" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><rect width="100" height="100" fill="#fff"/>
    <path class="cx-gt" d="${L.gt}" fill="#000"/><path class="cx-caret" d="${L.caret}" fill="#000"/></mask>
    <g class="cx-puff" style="${O(L.C)}"><g mask="url(#m${u})"><g class="cx-rot" style="${O(L.C)}"><g class="cx-run" style="${O(L.C)}">
    <path d="${L.sil}"/>${L.wedges.map((_: Geo, i: number) => `<g class="cx-w" style="${O(L.C)}"><path d="${L.sil}" clip-path="url(#cxw${i}-${u})"/></g>`).join('')}
    </g></g></g></g>`,
  beats: {
    ripple: (el) => $$(el, '.cx-w').map((w, i) => anim(w, [{ transform: 'scale(1)' }, { transform: 'scale(1.05)' }, { transform: 'scale(1)' }], { duration: 900, delay: i * 110, easing: EIO })),
    blink: (el) => [anim($(el, '.cx-caret'), [0, .16, .33, .5, .66, .83, 1].map((o, i) => ({ offset: o, opacity: i % 2 ? 0 : 1, easing: STEP })), { duration: 1800 })],
  },
  idle: (el) => weighted([[5, ['ripple']], [3, ['blink']], [2, ['ripple', 'blink']]]),
  run: (el) => [
    loop($(el, '.cx-run'), [{ transform: 'rotate(0deg)', easing: 'cubic-bezier(.55,0,.3,1.22)' }, { offset: .5, transform: 'rotate(420deg)', easing: 'cubic-bezier(.55,0,.3,1.22)' }, { transform: 'rotate(0deg)' }], { duration: 4400 }),
    ...$$(el, '.cx-w').map((w, i) => loop(w, [{ transform: 'scale(1)' }, { transform: 'scale(1.07)' }, { transform: 'scale(1)' }], { duration: 1100, delay: (i / 8 - 1) * 1100, easing: EIO })),
    loop($(el, '.cx-gt'), [[0, 0], [.06, 1.5], [.16, 0], [.24, 1.5], [.34, 0], [.62, 1.5], [.72, 0], [1, 0]].map(([o, x]) => ({ offset: o, transform: `translate(${x}px,0)`, easing: EOUT })), { duration: 1700 }),
    loop($(el, '.cx-caret'), [{ opacity: 1, easing: STEP }, { offset: .5, opacity: 0, easing: STEP }, { opacity: 0 }], { duration: 1060 }),
  ],
  hover: (el) => [
    anim($(el, '.cx-puff'), [{ transform: 'scale(1)', easing: EOUT }, { offset: .22, transform: 'scale(1.09)', easing: SPR }, { transform: 'scale(1)' }], { duration: 1000 }),
    anim($(el, '.cx-caret'), [0, .2, .4, .6, .8].map((o, i) => ({ offset: o, opacity: i % 2 ? 0 : 1, easing: STEP })), { duration: 1000 }),
  ],
};
