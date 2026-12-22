import { $, anim, loop } from '../runtime'

export const tr = (x: number, y: number) => `translate(${(+x).toFixed(2)}px,${(+y).toFixed(2)}px)`;
export const hold = (node: Element, prop: string, v: string | number, opts: KeyframeAnimationOptions) => anim(node, [{ [prop]: v }, { [prop]: v }], opts);
export const holdLoop = (node: Element, prop: string, v: string | number) => loop(node, [{ [prop]: v }, { [prop]: v }], { duration: 1000 });
export const cp = (id: string, d: number) => `<clipPath id="${id}"><path d="${d}"/></clipPath>`;
