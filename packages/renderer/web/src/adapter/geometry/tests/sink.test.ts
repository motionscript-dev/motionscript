import { describe, expect, it } from "vitest";
import type { PathData } from "../../../doc";
import { PathBuilder } from "../../../doc";
import { arcTo, parseSvgPath } from "../../svg-path";
import { EllipseGeometry } from "../ellipse";
import { RectGeometry } from "../rect";
import type { ShapeGeometry } from "../base";

/** Deterministic, so a failure reproduces from its seed. */
function random(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Values that print in every form a number can take: exponents both ways, −0, long fractions. */
function awkward(rand: () => number): number {
    const pick = rand();
    if (pick < 0.1) return -0;
    if (pick < 0.2) return (rand() - 0.5) * 1e-8;
    if (pick < 0.25) return (rand() - 0.5) * 1e22;
    if (pick < 0.4) return Math.round((rand() - 0.5) * 400);
    return (rand() - 0.5) * 400;
}

/** What the adapter drew from before: the SVG string, parsed. */
const parsed = <G>(shape: ShapeGeometry<any, G>): PathData | null => {
    const svg = shape.buildSVGPath(shape.geometry);
    return svg ? parseSvgPath(svg) : null;
};

const bits = (d: PathData | null) => d && { verbs: [...d.verbs], points: [...new Uint32Array(d.points.buffer)] };

function rectState(rand: () => number): Record<string, unknown> {
    const radius = rand() < 0.4 ? 0 : rand() < 0.5 ? awkward(rand) : { topLeft: awkward(rand), topRight: rand() * 30, bottomRight: 0, bottomLeft: rand() * 80 };
    return {
        x: awkward(rand), y: awkward(rand), width: Math.abs(awkward(rand)), height: Math.abs(awkward(rand)),
        cornerRadius: radius, cornerStyle: rand() < 0.3 ? "angled" : "rounded",
    };
}

function ellipseState(rand: () => number): Record<string, unknown> {
    return {
        x: awkward(rand), y: awkward(rand), width: Math.abs(awkward(rand)), height: Math.abs(awkward(rand)),
        ...(rand() < 0.5 && { sweep: rand() < 0.2 ? -270 : awkward(rand) }),
        ...(rand() < 0.5 && { startAngle: awkward(rand) }),
        ...(rand() < 0.5 && { ratio: rand() < 0.2 ? 1 : rand() }),
    };
}

const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.prototype.every.call(a, (v, i) => v === b[i]);

/** `arcTo` as it reads in the SVG notes, with a closure for a point and one for a tangent. */
function plainArcTo(b: PathBuilder, x1: number, y1: number, rx: number, ry: number, phi: number, large: boolean, sweep: boolean, x2: number, y2: number) {
    if (rx === 0 || ry === 0) return void b.lineTo(x2, y2);
    const c = Math.cos(phi), s = Math.sin(phi);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const xp = c * dx + s * dy, yp = -s * dx + c * dy;
    const lam = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
    if (lam > 1) {
        rx *= Math.sqrt(lam);
        ry *= Math.sqrt(lam);
    }
    const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
    const den = rx * rx * yp * yp + ry * ry * xp * xp;
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
    const cxp = (k * rx * yp) / ry, cyp = (-k * ry * xp) / rx;
    const cx = c * cxp - s * cyp + (x1 + x2) / 2, cy = s * cxp + c * cyp + (y1 + y2) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
    let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const n = Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9), seg = dt / n, alpha = (4 / 3) * Math.tan(seg / 4);
    const point = (t: number) => [cx + rx * Math.cos(t) * c - ry * Math.sin(t) * s, cy + rx * Math.cos(t) * s + ry * Math.sin(t) * c];
    const tangent = (t: number) => [-rx * Math.sin(t) * c - ry * Math.cos(t) * s, -rx * Math.sin(t) * s + ry * Math.cos(t) * c];
    for (let i = 0; i < n; i++) {
        const ta = t1 + i * seg, tb = ta + seg;
        const [ax, ay] = point(ta), [bx, by] = point(tb), [dax, day] = tangent(ta), [dbx, dby] = tangent(tb);
        b.cubicTo(ax + alpha * dax, ay + alpha * day, bx - alpha * dbx, by - alpha * dby, i === n - 1 ? x2 : bx, i === n - 1 ? y2 : by);
    }
}

describe("a shape outline written straight into path data", () => {
    it("is bit for bit the parsed SVG string, for rects and ellipses", () => {
        const rand = random(7);
        for (let i = 0; i < 4000; i++) {
            const shape: ShapeGeometry<any, any> = i % 2 === 0 ? new RectGeometry(rectState(rand) as never) : new EllipseGeometry(ellipseState(rand) as never);
            expect(bits(shape.buildPathData(shape.geometry)), JSON.stringify(shape.fullState)).toEqual(bits(parsed(shape)));
        }
    });

    it("takes the string route for a number the string cannot carry", () => {
        for (const bad of [NaN, Infinity, -Infinity]) {
            const rect = new RectGeometry({ x: bad, y: 0, width: 10, height: 10 } as never);
            const ellipse = new EllipseGeometry({ x: 0, y: 0, width: bad, height: 10 } as never);
            expect(bits(rect.buildPathData(rect.geometry))).toEqual(bits(parsed(rect)));
            expect(bits(ellipse.buildPathData(ellipse.geometry))).toEqual(bits(parsed(ellipse)));
        }
    });

    it("is nothing for an empty outline", () => {
        const ring = new EllipseGeometry({ x: 0, y: 0, width: 10, height: 10, ratio: 1 } as never);
        expect(ring.buildSVGPath(ring.geometry)).toBe("");
        expect(ring.buildPathData(ring.geometry)).toBeNull();
    });

    it("keeps the SVG string as it was", () => {
        const rect = new RectGeometry({ x: 0, y: 0, width: 20, height: 10, cornerRadius: 2 } as never);
        expect(rect.buildSVGPath(rect.geometry)).toBe("M -8 -5 L 8 -5 A 2 2 0 0 1 10 -3 L 10 3 A 2 2 0 0 1 8 5 L -8 5 A 2 2 0 0 1 -10 3 L -10 -3 A 2 2 0 0 1 -8 -5 Z");
        // A radius that is not a number still rounds its corners, as `radius <= 0` never held for it.
        const unset = new RectGeometry({ x: 0, y: 0, width: 2, height: 2, cornerRadius: NaN } as never);
        expect(unset.buildSVGPath(unset.geometry)).toBe("M -1 -1 L 1 -1 A NaN NaN 0 0 1 NaN NaN L 1 1 A NaN NaN 0 0 1 NaN NaN L -1 1 A NaN NaN 0 0 1 NaN NaN L -1 -1 A NaN NaN 0 0 1 NaN NaN Z");
        const donut = new EllipseGeometry({ x: 0, y: 0, width: 4, height: 2, ratio: 0.5 } as never);
        expect(donut.buildSVGPath(donut.geometry)).toBe("M -2 0 A 2 1 0 1 0 2 0 A 2 1 0 1 0 -2 0 Z M -1 0 A 1 0.5 0 1 1 1 0 A 1 0.5 0 1 1 -1 0 Z");
    });

    it("turns arcs into the same cubics as their plain form", () => {
        const rand = random(7);
        for (let i = 0; i < 5000; i++) {
            const x = (rand() - 0.5) * 500, y = (rand() - 0.5) * 500;
            const args = [(rand() - 0.5) * 500, (rand() - 0.5) * 500, rand() < 0.05 ? 0 : rand() * 300, rand() * 300, rand() < 0.5 ? 0 : rand() * 6, rand() < 0.5, rand() < 0.5, (rand() - 0.5) * 500, (rand() - 0.5) * 500] as const;
            const b = new PathBuilder().moveTo(x, y), plain = new PathBuilder().moveTo(x, y);
            arcTo(b, ...args);
            plainArcTo(plain, ...args);
            // Bit for bit, but against this machine's own sines: their last digit isn't the same everywhere.
            const got = b.build(), told = plain.build();
            if (!same(got.verbs, told.verbs) || !same(new Uint32Array(got.points.buffer), new Uint32Array(told.points.buffer))) expect({ i, ...got }).toEqual({ i, ...told });
        }
    });
});
