import { type Driver, SPR, SPR_BOUNCE, EIO, STEP, O, $, $$, anim, loop, weighted, blinkF, type Geo } from '../runtime'
import { LOGOS } from '../geometry'

// 9. Kimi Code: dome squish-breathes, eye holes blink (mask), caret types along the terminal bar.
export const kimi: Driver = {
  svg: (L, u) => `<mask id="m${u}a" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><rect width="100" height="100" fill="#fff"/>
    ${L.eyes.map((d: Geo, i: number) => `<path class="km-eye" d="${d}" fill="#000" style="${O(L.ec[i])}"/>`).join('')}</mask>
    <mask id="m${u}b" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><rect width="100" height="100" fill="#fff"/>
    <path d="${L.gt}" fill="#000"/><path class="km-caret" d="${L.caret}" fill="#000"/></mask>
    <g class="km-jelly" style="${O(L.base)}"><g class="km-dome" style="${O(L.domeBase)}"><path d="${L.dome}" mask="url(#m${u}a)"/></g>
    <path d="${L.bar}" mask="url(#m${u}b)"/><path class="km-dot" d="${L.dot}" style="${O(L.dotC)}"/></g>`,
  beats: {
    squish: (el) => [anim($(el, '.km-dome'), [{ transform: 'scale(1,1)', easing: EIO }, { offset: .38, transform: 'scale(1.045,.93)', easing: SPR }, { transform: 'scale(1,1)' }], { duration: 1500 })],
    blink: (el) => $$(el, '.km-eye').map((e) => anim(e, blinkF, { duration: 230, iterations: Math.random() < .3 ? 2 : 1 })),
    dot: (el) => [anim($(el, '.km-dot'), [{ transform: 'scale(1)', opacity: 1, easing: 'ease-in' }, { offset: .25, transform: 'scale(.55)', opacity: .5, easing: SPR_BOUNCE }, { transform: 'scale(1)', opacity: 1 }], { duration: 1100 })],
  },
  idle: () => weighted([[3, ['squish']], [4, ['blink']], [2, ['dot']], [1, ['squish', 'blink']]]),
  run: (el) => {
    const s = LOGOS.kimi.step, f = [];
    for (let i = 0; i <= 6; i++) f.push({ offset: i * .09, transform: `translate(${i * s}px,0)`, opacity: 1, easing: STEP });
    f.push({ offset: .64, transform: `translate(${6 * s}px,0)`, opacity: 0, easing: STEP }, { offset: .74, transform: `translate(${6 * s}px,0)`, opacity: 1, easing: STEP }, { offset: .84, transform: `translate(${6 * s}px,0)`, opacity: 0, easing: STEP }, { offset: .94, transform: 'translate(0px,0)', opacity: 1, easing: STEP }, { offset: 1, transform: 'translate(0px,0)', opacity: 1 });
    return [loop($(el, '.km-caret'), f, { duration: 2400 }),
      loop($(el, '.km-dome'), [{ transform: 'scale(1,1)' }, { offset: .5, transform: 'scale(1.02,.97)' }, { transform: 'scale(1,1)' }], { duration: 1200, easing: EIO })];
  },
  hover: (el) => [anim($(el, '.km-jelly'), [[0, 1, 1], [.16, 1.12, .88], [.36, .93, 1.07], [.56, 1.04, .96], [.76, .985, 1.015], [1, 1, 1]].map(([o, x, y]) => ({ offset: o, transform: `scale(${x},${y})`, easing: 'ease-in-out' })), { duration: 1000 })],
};
