// SVG path data (the strings ./geometry emits) into the doc's PathData. Arcs become cubics.

import type { PathCommand } from "@motionscript/core";

import { type PathData, PathBuilder, VERB } from "../doc";

/** Endpoint-parameterised arc → cubic segments (SVG implementation notes F.6). */
export function arcTo(b: PathBuilder, x1: number, y1: number, rx: number, ry: number, phi: number, large: boolean, sweep: boolean, x2: number, y2: number) {
    if (rx === 0 || ry === 0) {
        b.lineTo(x2, y2);
        return;
    }
    rx = Math.abs(rx);
    ry = Math.abs(ry);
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
    let k = Math.sqrt(Math.max(0, num / den));
    if (large === sweep) k = -k;
    const cxp = (k * rx * yp) / ry, cyp = (-k * ry * xp) / rx;
    const cx = c * cxp - s * cyp + (x1 + x2) / 2, cy = s * cxp + c * cyp + (y1 + y2) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
    let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const n = Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9);
    const seg = dt / n;
    const alpha = (4 / 3) * Math.tan(seg / 4);
    // Each point and tangent written out as one expression, the same as a closure
    // would compute it: no array per point on a path every shape draws through.
    for (let i = 0; i < n; i++) {
        const ta = t1 + i * seg, tb = ta + seg;
        const cosA = Math.cos(ta), sinA = Math.sin(ta), cosB = Math.cos(tb), sinB = Math.sin(tb);
        const ax = cx + rx * cosA * c - ry * sinA * s, ay = cy + rx * cosA * s + ry * sinA * c;
        const bx = cx + rx * cosB * c - ry * sinB * s, by = cy + rx * cosB * s + ry * sinB * c;
        const dax = -rx * sinA * c - ry * cosA * s, day = -rx * sinA * s + ry * cosA * c;
        const dbx = -rx * sinB * c - ry * cosB * s, dby = -rx * sinB * s + ry * cosB * c;
        b.cubicTo(ax + alpha * dax, ay + alpha * day, bx - alpha * dbx, by - alpha * dby, i === n - 1 ? x2 : bx, i === n - 1 ? y2 : by);
    }
}

/** How many numbers each command takes. */
const TAKES: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** Draws SVG's commands into a {@link PathBuilder}: relative ones from where the last left off, smooth ones from its handle. */
class Pen {
    readonly to = new PathBuilder();
    private x = 0;
    private y = 0;
    private sx = 0;
    private sy = 0;
    /** The last cubic's second handle, and the last quadratic's only one. */
    private lcx = 0;
    private lcy = 0;
    private lqx = 0;
    private lqy = 0;
    private prev = "";

    /** One command and its numbers in the order SVG writes them, those it doesn't take left out. */
    draw(cmd: string, a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0): void {
        const C = cmd.toUpperCase(), rel = cmd !== C, { to, x, y, prev } = this;
        const ox = rel ? x : 0, oy = rel ? y : 0;
        switch (C) {
            case "M":
                to.moveTo((this.x = this.sx = ox + a), (this.y = this.sy = oy + b));
                break;
            case "L": to.lineTo((this.x = ox + a), (this.y = oy + b)); break;
            case "H": to.lineTo((this.x = ox + a), y); break;
            case "V": to.lineTo(x, (this.y = oy + a)); break;
            case "C":
                this.cubic(ox + a, oy + b, ox + c, oy + d, ox + e, oy + f);
                break;
            case "S": {
                const r = prev === "C" || prev === "S";
                this.cubic(r ? 2 * x - this.lcx : x, r ? 2 * y - this.lcy : y, ox + a, oy + b, ox + c, oy + d);
                break;
            }
            case "Q": this.quad(ox + a, oy + b, ox + c, oy + d); break;
            case "T": {
                const r = prev === "Q" || prev === "T";
                this.quad(r ? 2 * x - this.lqx : x, r ? 2 * y - this.lqy : y, ox + a, oy + b);
                break;
            }
            case "A":
                arcTo(to, x, y, a, b, (c * Math.PI) / 180, d !== 0, e !== 0, (this.x = ox + f), (this.y = oy + g));
                break;
            case "Z": to.close(); this.x = this.sx; this.y = this.sy; break;
        }
        this.prev = C;
    }

    private cubic(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
        this.to.cubicTo(x1, y1, (this.lcx = x2), (this.lcy = y2), (this.x = x), (this.y = y));
    }

    private quad(x1: number, y1: number, x: number, y: number): void {
        this.to.quadTo((this.lqx = x1), (this.lqy = y1), (this.x = x), (this.y = y));
    }
}

export function parseSvgPath(d: string): PathData {
    const pen = new Pen();
    const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
    let i = 0;
    let cmd = "";
    const num = () => Number(tokens[i++]);
    const letter = () => /[a-zA-Z]/.test(tokens[i]);
    while (i < tokens.length) {
        if (letter()) cmd = tokens[i++];
        const takes = TAKES[cmd.toUpperCase()];
        if (takes === undefined) { i++; pen.draw(cmd); continue; }
        const a = Array.from({ length: takes }, num);
        pen.draw(cmd, ...(a as [number]));
        // Numbers that go on after a move, or after the end, are lines.
        if (cmd === "M") cmd = "L";
        else if (cmd === "m") cmd = "l";
        else if (takes === 0 && i < tokens.length && !letter()) cmd = "L";
    }
    return pen.to.build();
}

/** `pathOfCommands` where every command says where its own points are, written straight down; undefined where one does not. */
function plainPath(data: readonly PathCommand[]): PathData | null | undefined {
    let n = 0;
    for (const { type } of data) {
        if (type === "C") n += 6;
        else if (type === "L" || type === "M") n += 2;
        else if (type === "Q") n += 4;
        else if (type !== "Z" && type !== "z") return undefined;
    }
    const verbs = new Uint8Array(data.length), points = new Float32Array(n);
    let k = 0, sum: number = 0;
    for (let i = 0; i < data.length; i++) {
        const c = data[i];
        switch (c.type) {
            case "C":
                sum += c.x1 + c.y1 + c.x2 + c.y2 + c.x + c.y;
                verbs[i] = VERB.cubic;
                points[k++] = c.x1; points[k++] = -c.y1; points[k++] = c.x2; points[k++] = -c.y2; points[k++] = c.x; points[k++] = -c.y;
                break;
            case "Q":
                sum += c.x1 + c.y1 + c.x + c.y;
                verbs[i] = VERB.quad;
                points[k++] = c.x1; points[k++] = -c.y1; points[k++] = c.x; points[k++] = -c.y;
                break;
            case "M": case "L":
                sum += c.x + c.y;
                verbs[i] = c.type === "M" ? VERB.move : VERB.line;
                points[k++] = c.x; points[k++] = -c.y;
                break;
            default: verbs[i] = VERB.close;
        }
    }
    return finite(sum) ? { verbs, points } : null;
}

/**
 * A list of commands as `parseSvgPath(toPathString(…))` reads it, without the string, turned y down. Null where a number in it is
 * none: a string says something else then.
 */
export function pathOfCommands(data: readonly PathCommand[]): PathData | null {
    const plain = plainPath(data);
    if (plain !== undefined) return plain;
    const pen = new Pen();
    for (const c of data) {
        switch (c.type) {
            case "M": case "m": case "L": case "l": case "T": case "t":
                if (!finite(c.x + c.y)) return null;
                pen.draw(c.type, c.x, -c.y);
                break;
            case "H": case "h":
                if (!finite(c.x)) return null;
                pen.draw(c.type, c.x);
                break;
            case "V": case "v":
                if (!finite(c.y)) return null;
                pen.draw(c.type, -c.y);
                break;
            case "C": case "c":
                if (!finite(c.x1 + c.y1 + c.x2 + c.y2 + c.x + c.y)) return null;
                pen.draw(c.type, c.x1, -c.y1, c.x2, -c.y2, c.x, -c.y);
                break;
            case "S": case "s":
                if (!finite(c.x2 + c.y2 + c.x + c.y)) return null;
                pen.draw(c.type, c.x2, -c.y2, c.x, -c.y);
                break;
            case "Q": case "q":
                if (!finite(c.x1 + c.y1 + c.x + c.y)) return null;
                pen.draw(c.type, c.x1, -c.y1, c.x, -c.y);
                break;
            case "A": case "a":
                if (!finite(c.rx + c.ry + c.rotation + c.largeArc + c.x + c.y)) return null;
                pen.draw(c.type, c.rx, c.ry, c.rotation, c.largeArc, c.sweep === 1 ? 0 : 1, c.x, -c.y);
                break;
            case "Z": case "z": pen.draw(c.type); break;
        }
    }
    return pen.to.build();
}

/** `Number.isFinite`, which a sum with text in it is not either. */
const finite = (sum: unknown): boolean => Number.isFinite(sum);
