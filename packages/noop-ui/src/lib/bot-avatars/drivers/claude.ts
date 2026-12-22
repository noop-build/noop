import { type Driver, SPR, SPR_SOFT, SPR_BOUNCE, EIO, EOUT, O, $, $$, anim, loop, weighted, type Geo } from '../runtime'
import { LOGOS } from '../geometry'

// Clip paths are per instance (suffix `u`) so several avatars can share a page.
const clip = (id: string, d: string, evenodd = false) => `<clipPath id="${id}"${evenodd ? ' clip-rule="evenodd"' : ''}><path d="${d}"${evenodd ? ' clip-rule="evenodd"' : ''}/></clipPath>`
// 2. Claude: one clipped wedge per ray, stretched along its own axis from the spark center.
const ext = (a: number, s: number) => `rotate(${a}deg) scale(${s},1) rotate(${-a}deg)`;
export const claude: Driver = {
  svg: (L, u) => `<defs>${clip(`clcore-${u}`, L.core)}${L.rays.map((r: { clip: string }, i: number) => clip(`clw${i}-${u}`, r.clip)).join('')}</defs><g class="cl-turn" style="${O(L.C)}"><path d="${L.d}" clip-path="url(#clcore-${u})"/>
    ${L.rays.map((r: Geo, i: number) => `<g class="cl-ray" style="${O(L.C)}"><path d="${L.d}" clip-path="url(#clw${i}-${u})"/></g>`).join('')}
    ${L.rays.map((r: Geo) => { const t = r.a * Math.PI / 180, x = L.C[0] + r.r * Math.cos(t), y = L.C[1] + r.r * Math.sin(t); return `<circle class="cl-dot" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="1.9" fill="currentColor" opacity="0"/>`; }).join('')}</g>`,
  beats: {
    twinkle: (el) => {
      const L = LOGOS.claude, rays = $$(el, '.cl-ray'), n = 1 + ((Math.random() * 3) | 0), out: Animation[] = [];
      const ids = [...rays.keys()].sort(() => Math.random() - .5).slice(0, n);
      ids.forEach((i, k) => { const a = L.rays[i].a; out.push(anim(rays[i], [{ transform: ext(a, 1), easing: EOUT }, { offset: .28, transform: ext(a, 1.16), easing: SPR }, { transform: ext(a, 1) }], { duration: 1200, delay: k * 170 })); });
      return out;
    },
    turn: (el) => [anim($(el, '.cl-turn'), [{ transform: 'rotate(0deg)', easing: SPR }, { offset: .45, transform: 'rotate(30deg)' }, { offset: .52, transform: 'rotate(30deg)', easing: SPR_SOFT }, { transform: 'rotate(0deg)' }], { duration: 2400 })],
  },
  idle: () => weighted([[8, ['twinkle']], [2, ['turn']]]),
  run: (el) => {
    const L = LOGOS.claude, P = 1500, out: Animation[] = [];
    $$(el, '.cl-ray').forEach((r, i) => { const a = L.rays[i].a; out.push(loop(r, [{ offset: 0, transform: ext(a, 1), easing: EOUT }, { offset: .12, transform: ext(a, 1.18), easing: EIO }, { offset: .42, transform: ext(a, 1) }, { offset: 1, transform: ext(a, 1) }], { duration: P, delay: (i / 12 - 1) * P })); });
    $$(el, '.cl-dot').forEach((d, i) => {
      const { a, r } = L.rays[i], t = a * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), tr = (k: number, sc: number) => `translate(${(c * k).toFixed(2)}px,${(s * k).toFixed(2)}px) scale(${sc})`;
      d.style.transformOrigin = `${(L.C[0] + r * c).toFixed(2)}px ${(L.C[1] + r * s).toFixed(2)}px`;
      out.push(loop(d, [{ offset: 0, opacity: 0, transform: tr(r * .16, 1) }, { offset: .1, opacity: 0, transform: tr(r * .16, 1) }, { offset: .14, opacity: 1, transform: tr(r * .2, 1), easing: 'cubic-bezier(.1,.6,.3,1)' }, { offset: .5, opacity: 0, transform: tr(r * .5, .4) }, { offset: 1, opacity: 0, transform: tr(r * .5, .4) }], { duration: P, delay: (i / 12 - 1) * P }));
    });
    return out;
  },
  hover: (el) => $$(el, '.cl-ray').map((r, i) => { const a = LOGOS.claude.rays[i].a; return anim(r, [{ transform: ext(a, 1), easing: EOUT }, { offset: .18, transform: ext(a, 1.24), easing: SPR_BOUNCE }, { transform: ext(a, 1) }], { duration: 1100 }); }),
};
