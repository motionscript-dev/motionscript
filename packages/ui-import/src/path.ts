/**
 * SVG path data through a matrix into the engine's unit box (-0.5..0.5 on each axis, y down).
 * Everything becomes absolute lines and cubics, so any matrix (rotation and skew included) applies exactly.
 */

type Point = [number, number];

/** Cubic segments standing for one SVG elliptical arc (the spec's endpoint-to-centre conversion). */
function arc(from: Point, rx: number, ry: number, turn: number, large: number, sweep: number, to: Point): Point[][] {
    if (!rx || !ry || (from[0] === to[0] && from[1] === to[1])) return [[from, to, to]];
    const phi = (turn * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const dx = (from[0] - to[0]) / 2;
    const dy = (from[1] - to[1]) / 2;
    const x = cos * dx + sin * dy;
    const y = -sin * dx + cos * dy;
    rx = Math.abs(rx);
    ry = Math.abs(ry);
    const grow = (x * x) / (rx * rx) + (y * y) / (ry * ry);
    if (grow > 1) {
        rx *= Math.sqrt(grow);
        ry *= Math.sqrt(grow);
    }
    const num = rx * rx * ry * ry - rx * rx * y * y - ry * ry * x * x;
    const den = rx * rx * y * y + ry * ry * x * x;
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
    const cxp = (k * rx * y) / ry;
    const cyp = (-k * ry * x) / rx;
    const cx = cos * cxp - sin * cyp + (from[0] + to[0]) / 2;
    const cy = sin * cxp + cos * cyp + (from[1] + to[1]) / 2;
    const angle = (ux: number, uy: number) => Math.atan2(uy, ux);
    const start = angle((x - cxp) / rx, (y - cyp) / ry);
    let delta = angle((-x - cxp) / rx, (-y - cyp) / ry) - start;
    if (!sweep && delta > 0) delta -= 2 * Math.PI;
    if (sweep && delta < 0) delta += 2 * Math.PI;
    const parts = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-6));
    const step = delta / parts;
    const handle = (4 / 3) * Math.tan(step / 4);
    const at = (a: number): Point => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
    const slope = (a: number): Point => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
    return Array.from({ length: parts }, (_, i) => {
        const a = start + step * i;
        const b = a + step;
        const p0 = at(a);
        const p1 = at(b);
        const d0 = slope(a);
        const d1 = slope(b);
        return [
            [p0[0] + handle * d0[0], p0[1] + handle * d0[1]],
            [p1[0] - handle * d1[0], p1[1] - handle * d1[1]],
            p1,
        ] as Point[];
    });
}

/** `d` mapped by `[a, b, c, d, e, f]` into pixels, then normalised to a `width` × `height` box. */
export function unitPath(d: string, matrix: readonly number[], width: number, height: number): string {
    const [a, b, c, e2, tx, ty] = matrix;
    let i = 0;
    const skip = () => {
        while (i < d.length && /[\s,]/.test(d[i])) i++;
    };
    const num = (): number => {
        skip();
        const m = /^[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/i.exec(d.slice(i));
        if (!m) throw new Error(`Unreadable path data at ${i}: ${d.slice(i, i + 20)}`);
        i += m[0].length;
        return +m[0];
    };
    const flag = (): number => {
        skip();
        return +d[i++];
    };
    const unit = ([x, y]: Point): string => `${+((a * x + c * y + tx) / width - 0.5).toFixed(5)} ${+((b * x + e2 * y + ty) / height - 0.5).toFixed(5)}`;
    const out: string[] = [];
    let cmd = '';
    let at: Point = [0, 0];
    let start: Point = [0, 0];
    let cubic: Point | null = null;
    let quad: Point | null = null;
    skip();
    while (i < d.length) {
        if (/[a-z]/i.test(d[i])) cmd = d[i++];
        const rel = cmd === cmd.toLowerCase();
        const type = cmd.toUpperCase();
        const point = (): Point => {
            const x = num();
            const y = num();
            return rel ? [at[0] + x, at[1] + y] : [x, y];
        };
        const mirror = (p: Point | null): Point => (p ? [2 * at[0] - p[0], 2 * at[1] - p[1]] : at);
        let nextCubic: Point | null = null;
        let nextQuad: Point | null = null;
        if (type === 'Z') {
            out.push('Z');
            at = start;
        } else if (type === 'M') {
            at = point();
            start = at;
            out.push(`M ${unit(at)}`);
            cmd = rel ? 'l' : 'L';
        } else if (type === 'L' || type === 'H' || type === 'V') {
            if (type === 'L') at = point();
            else if (type === 'H') {
                const x = num();
                at = [rel ? at[0] + x : x, at[1]];
            } else {
                const y = num();
                at = [at[0], rel ? at[1] + y : y];
            }
            out.push(`L ${unit(at)}`);
        } else if (type === 'C' || type === 'S') {
            const c1: Point = type === 'C' ? point() : mirror(cubic);
            const c2 = point();
            const end = point();
            out.push(`C ${unit(c1)} ${unit(c2)} ${unit(end)}`);
            nextCubic = c2;
            at = end;
        } else if (type === 'Q' || type === 'T') {
            const q: Point = type === 'Q' ? point() : mirror(quad);
            const end = point();
            out.push(`C ${unit([at[0] + (2 / 3) * (q[0] - at[0]), at[1] + (2 / 3) * (q[1] - at[1])])} ${unit([end[0] + (2 / 3) * (q[0] - end[0]), end[1] + (2 / 3) * (q[1] - end[1])])} ${unit(end)}`);
            nextQuad = q;
            at = end;
        } else if (type === 'A') {
            const rx = num();
            const ry = num();
            const turn = num();
            const large = flag();
            const sweep = flag();
            const end = point();
            for (const [c1, c2, p] of arc(at, rx, ry, turn, large, sweep, end)) out.push(`C ${unit(c1)} ${unit(c2)} ${unit(p)}`);
            at = end;
        } else {
            throw new Error(`Unknown path command "${cmd}".`);
        }
        cubic = nextCubic;
        quad = nextQuad;
        skip();
    }
    return out.join(' ');
}
