import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo, type AvatarEl } from '../runtime'
import { cp } from './kit-c'

// 2. Oh My Pi: the pi glyph has legs, so it walks (legs lift alternately, bar rocks), taps a foot and hops.
const omHop = (el: AvatarEl, h: number, dur: number) => anim($(el, '.om-hop'), [{ transform: 'translate(0px,0px) scale(1,1)', easing: EOUT }, { offset: .16, transform: 'translate(0px,0px) scale(1.07,.9)', easing: 'cubic-bezier(.2,.8,.3,1)' },
  { offset: .45, transform: `translate(0px,${-h}px) scale(.96,1.05)`, easing: 'cubic-bezier(.5,0,.8,.5)' }, { offset: .66, transform: 'translate(0px,0px) scale(1.05,.94)', easing: SPR }, { transform: 'translate(0px,0px) scale(1,1)' }], { duration: dur });
export const omp: Driver = {
  name: 'Oh My Pi', palette: 'violet',
  svg: (L, u) => `<defs>${cp('omb' + u, L.bar)}${L.legs.map((c: Geo, i: number) => cp(`oml${u}_${i}`, c)).join('')}</defs>
    <g class="om-hop" style="${O(L.foot)}"><g class="om-bar" style="${O(L.barC)}"><path d="${L.d}" fill-rule="evenodd" clip-path="url(#omb${u})"/></g>
    ${L.legs.map((_: Geo, i: number) => `<g class="om-leg" style="${O(L.legTop[i])}"><path d="${L.d}" fill-rule="evenodd" clip-path="url(#oml${u}_${i})"/></g>`).join('')}</g>`,
  beats: {
    tap: (el) => [anim($$(el, '.om-leg')[1], [{ transform: 'scale(1,1)', easing: EOUT }, { offset: .18, transform: 'scale(1,.8)', easing: SPR_BOUNCE }, { offset: .5, transform: 'scale(1,1)', easing: EOUT }, { offset: .68, transform: 'scale(1,.8)', easing: SPR_BOUNCE }, { transform: 'scale(1,1)' }], { duration: 1100 })],
    hop: (el) => [omHop(el, 5, 1000)],
  },
  idle: () => weighted([[5, ['tap']], [4, ['hop']]]),
  run: (el) => {
    const P = 900, legs = $$(el, '.om-leg');
    const step = [{ transform: 'scale(1,1)', easing: EIO }, { offset: .25, transform: 'scale(1,.76)', easing: EIO }, { offset: .5, transform: 'scale(1,1)' }, { transform: 'scale(1,1)' }];
    return [loop(legs[0], step, { duration: P }), loop(legs[1], step, { duration: P, delay: -P / 2 }),
      loop($(el, '.om-bar'), [{ transform: 'rotate(-4deg)', easing: EIO }, { offset: .5, transform: 'rotate(4deg)', easing: EIO }, { transform: 'rotate(-4deg)' }], { duration: P, delay: -P * .875 }),
      loop($(el, '.om-hop'), [{ transform: 'translate(0px,0px)', easing: EIO }, { offset: .5, transform: 'translate(0px,-1.6px)', easing: EIO }, { transform: 'translate(0px,0px)' }], { duration: P / 2, delay: -P / 8 })];
  },
  hover: (el) => [omHop(el, 8, 1000), anim($(el, '.om-bar'), [{ transform: 'rotate(0deg)' }, { offset: .4, transform: 'rotate(-10deg)', easing: SPR_BOUNCE }, { transform: 'rotate(0deg)' }], { duration: 1000 })],
};
