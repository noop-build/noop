import { type Driver, SPR_BOUNCE, EOUT, STEP, pick, O, $, $$, anim, weighted, type Geo, type AvatarEl } from '../runtime'
import { LOGOS } from '../geometry'

// 3. Pi: grid cells. The exact official path stays as the base; a cell that moves is erased from the
//    base (mask) and drawn as its own square only while it is away, so the rest state has no seams.
//    Copy and eraser are visible only while the cell is off home; a stepped hold at home would show the
//    copy's anti-aliased edge as a hairline grid.
function piMove(el: AvatarEl, i: number, frames: Keyframe[], opts: KeyframeAnimationOptions) {
  const vis = frames.map((f: Geo) => ({ offset: f.offset, opacity: f.transform === piT(0, 0) && f.easing === STEP ? 0 : 1, easing: STEP }));
  const c = $$(el, '.pi-c')[i];
  return [anim(c, frames, opts), anim(c, vis, opts), anim($$(el, '.pi-e')[i], vis, opts)];
}
const piT = (dx: number, dy: number, s = 1) => `translate(${dx}px,${dy}px) scale(${s})`;
export const pi: Driver = {
  svg: (L, u) => `<mask id="m${u}" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><rect width="100" height="100" fill="#fff"/>
    ${L.cells.map((c: Geo) => `<rect class="pi-e" x="${c.x - .6}" y="${c.y - .6}" width="${L.u + 1.2}" height="${L.u + 1.2}" fill="#000" opacity="0"/>`).join('')}</mask>
    <g class="pi-all" fill="currentColor"><path d="${L.d}" mask="url(#m${u})"/>
    ${L.cells.map((c: Geo) => `<rect class="pi-c" x="${c.x}" y="${c.y}" width="${L.u}" height="${L.u}" opacity="0" style="${O([c.x + L.u / 2, c.y + L.u / 2])}"/>`).join('')}</g>`,
  beats: {
    pop: (el) => { const i = (Math.random() * 10) | 0; return piMove(el, i, [[0, 1], [.15, 1.14], [.3, 1.26], [.6, 1.14], [.75, 1], [1, 1]].map(([o, s]) => ({ offset: o, transform: piT(0, 0, s), easing: STEP })), { duration: 720 }); },
    slide: (el) => {
      const L = LOGOS.pi, has = (c: number, r: number) => L.cells.some((x: Geo) => x.c === c && x.r === r), moves: number[][] = [];
      L.cells.forEach((c: Geo, i: number) => [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dy]) => { const nc = c.c + dx, nr = c.r + dy; if (nc >= 0 && nc < 4 && nr >= 0 && nr < 4 && !has(nc, nr)) moves.push([i, dx, dy]); }));
      const [i, dx, dy] = pick(moves), u = L.u;
      return piMove(el, i, [[0, 0], [.1, .5], [.2, 1], [.62, 1], [.72, .5], [.82, 0], [1, 0]].map(([o, k]) => ({ offset: o, transform: piT(dx * u * k, dy * u * k), easing: STEP })), { duration: 1100 });
    },
  },
  idle: () => weighted([[1, ['pop']], [1, ['slide']]]),
  runEvery: 1700,
  runBeat: (el) => {
    // scatter to nearby grid offsets, cascade back in reading order
    const L = LOGOS.pi, u = L.u, out: Animation[] = [];
    L.cells.forEach((c: Geo, i: number) => {
      const [dx, dy] = pick([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]).map((v) => v * .5 * u);
      const k = c.r * 4 + c.c;
      out.push(...piMove(el, i, [[0, 0, 0], [.08, .5, 0], [.16, 1, 0], [.56, 1, 0], [.64, .5, 0], [.72, 0, 0], [1, 0, 0]].map(([o, f]) => ({ offset: o, transform: piT(dx * f * 2, dy * f * 2), easing: STEP })), { duration: 1500, delay: k * 35 }));
    });
    return out;
  },
  hover: (el) => {
    const L = LOGOS.pi;
    return L.cells.flatMap((c: Geo, i: number) => piMove(el, i, [{ offset: 0, transform: piT(0, 0), easing: EOUT }, { offset: .3, transform: piT(0, -L.u * .42), easing: SPR_BOUNCE }, { offset: .82, transform: piT(0, 0), easing: STEP }, { offset: 1, transform: piT(0, 0) }], { duration: 900, delay: (c.r * 4 + c.c) * 45 }));
  },
};
