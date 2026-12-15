import { type Driver, SPR, SPR_BOUNCE, EIO, EOUT, O, $, anim, loop, weighted } from '../runtime'
import { LOGOS } from '../geometry'
import { tr, cp } from './kit-c'

// 4. Prime Agent: a brush stroke. The tip flicks, the small stroke dabs, and while working the mark is
//    painted on along its own stroke direction (soft-edged mask wipe), held, then dried off the same way.
export const primeAgent: Driver = {
  name: 'Prime Agent', palette: 'indigo',
  svg: (L, u) => { const [cx, cy] = L.C; return `<defs>${cp('pab' + u, L.body)}${cp('pat' + u, L.tip)}
    <linearGradient id="pag${u}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000"/><stop offset=".07" stop-color="#fff"/><stop offset=".93" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
    <mask id="pam${u}" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><g transform="rotate(${L.angle} ${cx} ${cy})"><rect class="pa-wipe" x="${cx - 70}" y="${cy - 100}" width="140" height="200" fill="url(#pag${u})"/></g></mask></defs>
    <g mask="url(#pam${u})"><g class="pa-body" style="${O(L.C)}"><path d="${L.main}" fill-rule="evenodd" clip-path="url(#pab${u})"/>
    <g class="pa-tip" style="${O(L.tipP)}"><path d="${L.main}" fill-rule="evenodd" clip-path="url(#pat${u})"/></g></g>
    <g class="pa-dab" style="${O(L.dabC)}"><path d="${L.dab}"/></g></g>`; },
  beats: {
    flick: (el) => [anim($(el, '.pa-tip'), [{ transform: 'rotate(0deg)', easing: EOUT }, { offset: .25, transform: 'rotate(-13deg)', easing: SPR }, { transform: 'rotate(0deg)' }], { duration: 1200 })],
    dab: (el) => [anim($(el, '.pa-dab'), [{ transform: 'translate(0px,0px) scale(1)', easing: EIO }, { offset: .3, transform: 'translate(-1.6px,1.6px) scale(.88)', easing: SPR_BOUNCE }, { transform: 'translate(0px,0px) scale(1)' }], { duration: 1000 })],
  },
  idle: () => weighted([[5, ['flick']], [4, ['dab']], [1, ['dab', 'flick']]]),
  run: (el) => { const P = 2600; return [
    loop($(el, '.pa-wipe'), [{ offset: 0, transform: tr(-118, 0), easing: 'cubic-bezier(.35,0,.25,1)' }, { offset: .4, transform: tr(0, 0) }, { offset: .7, transform: tr(0, 0), easing: 'cubic-bezier(.55,0,.75,.4)' }, { offset: 1, transform: tr(118, 0) }], { duration: P }),
    loop($(el, '.pa-tip'), [{ offset: 0, transform: 'rotate(0deg)' }, { offset: .38, transform: 'rotate(0deg)', easing: EOUT }, { offset: .5, transform: 'rotate(-8deg)', easing: EIO }, { offset: .72, transform: 'rotate(0deg)' }, { offset: 1, transform: 'rotate(0deg)' }], { duration: P }),
    loop($(el, '.pa-dab'), [{ offset: 0, transform: 'scale(1)' }, { offset: .2, transform: 'scale(1)', easing: EOUT }, { offset: .27, transform: 'scale(.82)', easing: SPR_BOUNCE }, { offset: .5, transform: 'scale(1)' }, { offset: 1, transform: 'scale(1)' }], { duration: P })]; },
  hover: (el) => { const a = LOGOS['prime-agent'].angle * Math.PI / 180, c = Math.cos(a) * 3.2, s = Math.sin(a) * 3.2; return [
    anim($(el, '.pa-body'), [{ transform: tr(0, 0), easing: EOUT }, { offset: .22, transform: tr(c, s), easing: SPR }, { transform: tr(0, 0) }], { duration: 1000 }),
    anim($(el, '.pa-tip'), [{ transform: 'rotate(0deg)', easing: EOUT }, { offset: .26, transform: 'rotate(-14deg)', easing: SPR_BOUNCE }, { transform: 'rotate(0deg)' }], { duration: 1000 }),
    anim($(el, '.pa-dab'), [{ transform: 'translate(0px,0px) scale(1)', easing: EOUT }, { offset: .3, transform: `${tr(-c * .6, -s * .6)} scale(.86)`, easing: SPR_BOUNCE }, { transform: 'translate(0px,0px) scale(1)' }], { duration: 1000 })]; },
};
