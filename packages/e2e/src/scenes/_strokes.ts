import { PathShape, Rect, type StrokeProp } from '@motionscript/sdk';
import { el } from '../doc';

export const PAPER = '#fcfcfa';
export const INK = '#23262b';
export const BLUE = '#2a4fa8';
export const RED = '#c8452f';
export const GREEN = '#2f7d4f';
export const OCHRE = '#d19a2a';
export const PLUM = '#7a3b66';

export const LEAF = 'M -1 0 Q 0 -0.75 1 0 Q 0 0.75 -1 0 Z';

type Point = readonly [x: number, y: number];

const W = 960, H = 540;
const n = (v: number) => +v.toFixed(5);

/** A smooth curve through points (fractions of the stage, from its top left), as data in the stage's unit box. */
export function curve(points: readonly Point[], closed = false): string {
    const p = points.map(([x, y]): Point => [x - 0.5, y - 0.5]);
    const at = (i: number): Point => closed ? p[(i + p.length) % p.length] : p[Math.max(0, Math.min(p.length - 1, i))];
    let d = `M ${n(p[0][0])} ${n(p[0][1])}`;
    for (let i = 0; i < (closed ? p.length : p.length - 1); i++) {
        const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        d += ` C ${n(b[0] + (c[0] - a[0]) / 6)} ${n(b[1] + (c[1] - a[1]) / 6)} ${n(c[0] - (e[0] - b[0]) / 6)} ${n(c[1] - (e[1] - b[1]) / 6)} ${n(c[0])} ${n(c[1])}`;
    }
    return closed ? `${d} Z` : d;
}

/** Straight lines through points, as {@link curve} takes them. */
export function lines(points: readonly Point[], closed = false): string {
    return points.map(([x, y], i) => `${i ? 'L' : 'M'} ${n(x - 0.5)} ${n(y - 0.5)}`).join(' ') + (closed ? ' Z' : '');
}

export function ring(cx: number, cy: number, r: number): string {
    return curve(Array.from({ length: 24 }, (_, i): Point => [cx + (r * H * Math.cos((i / 24) * Math.PI * 2)) / W, cy + r * Math.sin((i / 24) * Math.PI * 2)]), true);
}

export const WAVE = curve([[0.08, 0.62], [0.2, 0.36], [0.34, 0.3], [0.5, 0.52], [0.62, 0.68], [0.76, 0.58], [0.93, 0.3]]);

/** A row of the same wave at height `y`, `h` tall. */
export function row(y: number, h = 0.1): string {
    return curve([[0.06, y + h * 0.4], [0.2, y - h * 0.5], [0.36, y - h * 0.6], [0.52, y + h * 0.2], [0.66, y + h * 0.6], [0.8, y + h * 0.2], [0.94, y - h * 0.6]]);
}

/** A stroked path over the whole stage. */
export function stroked(data: string, stroke: StrokeProp | StrokeProp[], props: Record<string, unknown> = {}) {
    return el(PathShape, { width: W, height: H, data, stroke, ...props });
}

export function sheet(children: unknown[]) {
    return el(Rect, { width: 'fill', height: 'fill', flow: 'freeform', align: { x: 0, y: 0 }, children: children as never });
}
