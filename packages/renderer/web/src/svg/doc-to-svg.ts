// A frame's doc as SVG vectors: what the renderer would draw, written as the
// shapes, paths, paints, clips and masks SVG has for it. What SVG cannot say
// exactly (a shader, procedural or sweep paint, a node effect, a brush stroke,
// a perspective transform, a 3D or surface texture) is handed to `raster`,
// which draws just that node, and lands as an <image> over its box.

import { BLEND_LIGHT, imageMatrix, isProjective, memberOp, mulX, pathBounds, transformPath, VERB, type ImageAsset, type Mat, type Member, type Node, type Paint, type PathData, type RGBA, type Shadow, type StrokeStyle, type TextSpec, type Xform } from "../doc";
import type { TextOutlines } from "./text-outlines";

export type Box = [number, number, number, number];

/** A subtree to write and where its parent's space sits in the drawing's (`transform`). */
export interface SvgPart {
    node: Node;
    transform: Xform;
}

export interface SvgHooks {
    /** A text node's glyphs, block-local; null when there is no shaper. */
    textOutlines?(spec: TextSpec): TextOutlines | null;
    /** An image's pixels as an href (a `data:` URL), or null when it has none to give. */
    imageHref?(asset: ImageAsset): string | null;
    /** `node` drawn alone under `transform` (its parent's space → the drawing's), as pixels covering `box` (the drawing's x, y, w, h). */
    raster?(node: Node, transform: Xform, box: Box): string | null;
}

export interface SvgOptions {
    /** The drawing's region (x, y, w, h); the parts' bounds when absent. */
    viewBox?: Box;
    /** `'outlines'`: glyphs as paths, as drawn (the default). `'text'`: `<text>` an editor can retype. */
    text?: "outlines" | "text";
}

export interface SvgResult {
    svg: string;
    viewBox: Box;
    /** Nodes written as pixels. */
    rasterized: number;
    /** Nodes left out: nothing could draw them here. */
    skipped: number;
}

const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];
const EMPTY: Box = [Infinity, Infinity, -Infinity, -Infinity];

const num = (n: number): string => {
    const r = Math.round(n * 1000) / 1000;
    return Object.is(r, -0) ? "0" : String(r);
};
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const byte = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
const hex = (c: RGBA) => `#${byte(c[0])}${byte(c[1])}${byte(c[2])}`;
const isIdentity = (m: Xform) => m.length === 6 && m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
const matrixAttr = (m: Xform) => (isIdentity(m) ? "" : ` transform="matrix(${[m[0], m[1], m[2], m[3], m[4], m[5]].map(num).join(" ")})"`);

const BLEND_CSS: Record<string, string> = {
    multiply: "multiply", screen: "screen", overlay: "overlay", darken: "darken", lighten: "lighten", colorDodge: "color-dodge",
    colorBurn: "color-burn", hardLight: "hard-light", softLight: "soft-light", difference: "difference", exclusion: "exclusion",
    hue: "hue", saturation: "saturation", color: "color", luminosity: "luminosity", plus: "plus-lighter",
};

export function pathD(d: PathData): string {
    const p = d.points;
    const out: string[] = [];
    let k = 0;
    for (const v of d.verbs) {
        if (v === VERB.move) out.push(`M${num(p[k++])} ${num(p[k++])}`);
        else if (v === VERB.line) out.push(`L${num(p[k++])} ${num(p[k++])}`);
        else if (v === VERB.quad) out.push(`Q${num(p[k++])} ${num(p[k++])} ${num(p[k++])} ${num(p[k++])}`);
        else if (v === VERB.cubic) out.push(`C${num(p[k++])} ${num(p[k++])} ${num(p[k++])} ${num(p[k++])} ${num(p[k++])} ${num(p[k++])}`);
        else if (v === VERB.close) out.push("Z");
    }
    return out.join("");
}

function apply(m: Xform, x: number, y: number): [number, number] {
    if (m.length === 9 && isProjective(m)) {
        const w = m[6] * x + m[7] * y + m[8];
        return [(m[0] * x + m[2] * y + m[4]) / w, (m[1] * x + m[3] * y + m[5]) / w];
    }
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function mapBox(m: Xform, b: Box): Box {
    if (!(b[2] >= b[0] && b[3] >= b[1])) return EMPTY;
    let out = EMPTY;
    for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]]) {
        const [px, py] = apply(m, x, y);
        out = [Math.min(out[0], px), Math.min(out[1], py), Math.max(out[2], px), Math.max(out[3], py)];
    }
    return out;
}

const union = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const outset = (b: Box, d: number): Box => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
const isEmpty = (b: Box) => !(b[2] >= b[0] && b[3] >= b[1]);

function inverse(m: Xform): Mat | null {
    if (isProjective(m)) return null;
    const det = m[0] * m[3] - m[1] * m[2];
    if (!det) return null;
    const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
    return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

function rectPath(x: number, y: number, w: number, h: number, radii: [number, number, number, number] = [0, 0, 0, 0]): PathData {
    const lim = Math.max(0, Math.min(w, h) / 2);
    const [tl, tr, br, bl] = radii.map((r) => Math.max(0, Math.min(r, lim)));
    const K = 0.5522847498;
    const v: number[] = [], p: number[] = [];
    const move = (a: number, b: number) => (v.push(VERB.move), p.push(a, b));
    const line = (a: number, b: number) => (v.push(VERB.line), p.push(a, b));
    const corner = (c1x: number, c1y: number, c2x: number, c2y: number, ex: number, ey: number) => (v.push(VERB.cubic), p.push(c1x, c1y, c2x, c2y, ex, ey));
    move(x + tl, y);
    line(x + w - tr, y);
    if (tr) corner(x + w - tr + tr * K, y, x + w, y + tr - tr * K, x + w, y + tr);
    line(x + w, y + h - br);
    if (br) corner(x + w, y + h - br + br * K, x + w - br + br * K, y + h, x + w - br, y + h);
    line(x + bl, y + h);
    if (bl) corner(x + bl - bl * K, y + h, x, y + h - bl + bl * K, x, y + h - bl);
    line(x, y + tl);
    if (tl) corner(x, y + tl - tl * K, x + tl - tl * K, y, x + tl, y);
    v.push(VERB.close);
    return { verbs: Uint8Array.from(v), points: Float32Array.from(p) };
}

function ellipsePath(x: number, y: number, w: number, h: number): PathData {
    const rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry, K = 0.5522847498;
    const kx = rx * K, ky = ry * K;
    return {
        verbs: Uint8Array.from([VERB.move, VERB.cubic, VERB.cubic, VERB.cubic, VERB.cubic, VERB.close]),
        points: Float32Array.from([
            cx + rx, cy,
            cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry,
            cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy,
            cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry,
            cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy,
        ]),
    };
}

/** Twice the signed area of `d`'s polygon of on-curve and control points: its winding. */
function winding(d: PathData): number {
    let a = 0, k = 0, sx = 0, sy = 0, x = 0, y = 0;
    const p = d.points;
    const to = (nx: number, ny: number) => {
        a += x * ny - nx * y;
        x = nx; y = ny;
    };
    for (const v of d.verbs) {
        if (v === VERB.move) {
            to(sx, sy);
            x = sx = p[k++]; y = sy = p[k++];
        } else if (v === VERB.close) to(sx, sy);
        else {
            const n = v === VERB.line ? 1 : v === VERB.quad ? 2 : 3;
            for (let i = 0; i < n; i++) to(p[k++], p[k++]);
        }
    }
    to(sx, sy);
    return a;
}

/** `d` traced the other way round, contour by contour. */
function reversed(d: PathData): PathData {
    const verbs: number[] = [], points: number[] = [];
    let k = 0, i = 0;
    const all = d.verbs;
    while (i < all.length) {
        if (all[i] !== VERB.move) {
            i++;
            continue;
        }
        // One contour: its segments' end points, then walked back.
        const segs: { v: number; pts: number[] }[] = [];
        const start = [d.points[k++], d.points[k++]];
        let closed = false;
        i++;
        while (i < all.length && all[i] !== VERB.move) {
            const v = all[i++];
            if (v === VERB.close) {
                closed = true;
                continue;
            }
            const n = v === VERB.line ? 2 : v === VERB.quad ? 4 : 6;
            segs.push({ v, pts: Array.from(d.points.subarray(k, k + n)) });
            k += n;
        }
        const ends = [start, ...segs.map((s) => s.pts.slice(-2))];
        verbs.push(VERB.move);
        points.push(...ends[ends.length - 1]);
        for (let s = segs.length - 1; s >= 0; s--) {
            const { v, pts } = segs[s];
            const to = ends[s];
            verbs.push(v);
            if (v === VERB.line) points.push(...to);
            else if (v === VERB.quad) points.push(pts[0], pts[1], ...to);
            else points.push(pts[2], pts[3], pts[0], pts[1], ...to);
        }
        if (closed) verbs.push(VERB.close);
    }
    return { verbs: Uint8Array.from(verbs), points: Float32Array.from(points) };
}

function memberPath(m: Member): PathData | null {
    const local = m.kind === "rect" ? rectPath(0, 0, m.w ?? 0, m.h ?? 0, m.radii) : m.kind === "ellipse" ? ellipsePath(0, 0, m.w ?? 0, m.h ?? 0) : m.path ?? null;
    if (!local) return null;
    return m.transform ? transformPath(local, m.transform) : local;
}

/** A leaf's outline in its own space (a compound's members unioned, as a bound). */
function leafGeometry(n: Node): PathData | null {
    switch (n.kind) {
        case "rect": return rectPath(0, 0, n.w, n.h, n.radii);
        case "ellipse": return ellipsePath(0, 0, n.w, n.h);
        case "path": return n.path ?? null;
        default: return null;
    }
}

const paintRasters = (p: Paint | undefined) => !!p && (p.kind === "sweep" || p.kind === "procedural" || p.kind === "shader");

class Writer {
    private defs: string[] = [];
    private ids = 0;
    rasterized = 0;
    skipped = 0;
    private images = new Map<ImageAsset, string | null>();

    constructor(private hooks: SvgHooks, private options: SvgOptions, private view: Box, private texts = new Map<Node, TextOutlines | null>()) {}

    defsMarkup(): string {
        return this.defs.length ? `<defs>${this.defs.join("")}</defs>` : "";
    }

    private id(prefix: string): string {
        return `${prefix}${++this.ids}`;
    }

    // ── bounds ──────────────────────────────────────────────────────────────

    /** Where `n` draws, in the space `m` maps its parent's into. */
    bounds(n: Node, m: Xform): Box {
        const own = mulX(m, n.transform);
        let b: Box;
        if (n.kind === "group") {
            b = EMPTY;
            const kids = n.mask ? n.children.slice(1) : n.children;
            for (const c of kids) b = union(b, this.bounds(c, own));
            if (n.clip && !isEmpty(b)) {
                const c = n.clip.path ? pathBounds(n.clip.path) : [n.clip.x, n.clip.y, n.clip.x + n.clip.w, n.clip.y + n.clip.h];
                const cb = mapBox(own, c as Box);
                b = [Math.max(b[0], cb[0]), Math.max(b[1], cb[1]), Math.min(b[2], cb[2]), Math.min(b[3], cb[3])];
            }
            const f = n.filter;
            if (f && !isEmpty(b)) {
                b = outset(b, 3 * f.sigma * scaleOf(own));
                if (f.kind === "dropShadow") {
                    // The offset is in the group's space: its linear part carries it into the drawing's.
                    const dx = own[0] * f.dx + own[2] * f.dy, dy = own[1] * f.dx + own[3] * f.dy;
                    b = union(b, [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy]);
                }
            }
            return b;
        }
        b = mapBox(own, this.localBounds(n));
        return b;
    }

    /** A leaf's box in its own space, its stroke and shadows included. */
    private localBounds(n: Node): Box {
        let b: Box = EMPTY;
        if (n.kind === "compound") {
            for (const m of n.members ?? []) {
                const p = memberPath(m);
                if (p && p.verbs.length) b = union(b, pathBounds(p));
            }
        } else if (n.kind === "text") {
            const t = this.textOf(n);
            for (const r of t?.runs ?? []) if (r.path.points.length) b = union(b, pathBounds(r.path));
            if (isEmpty(b) && n.text?.width && n.text.height) b = [-n.text.width / 2, -n.text.height / 2, n.text.width / 2, n.text.height / 2];
        } else if (n.kind === "ribbon") {
            for (const s of n.ribbon?.spines ?? []) {
                for (let i = 0; i < s.points.length; i += 8) {
                    const r = Math.max(s.points[i + 3], s.points[i + 4]) + (n.ribbon?.reach ?? 0);
                    b = union(b, [s.points[i] - r, s.points[i + 1] - r, s.points[i] + r, s.points[i + 1] + r]);
                }
            }
        } else {
            const g = leafGeometry(n);
            if (g && g.verbs.length) b = pathBounds(g);
        }
        if (isEmpty(b)) return b;
        const body = b;
        if (n.stroke) b = outset(b, (n.stroke.width / 2) * Math.max(1, Math.min(n.stroke.miter ?? 4, 4)));
        for (const s of n.shadows) b = union(b, outset([body[0] + s.dx, body[1] + s.dy, body[2] + s.dx, body[3] + s.dy], Math.max(0, s.spread) + 3 * s.sigma));
        return b;
    }

    private textOf(n: Node): TextOutlines | null {
        if (!this.texts.has(n)) this.texts.set(n, n.text && this.hooks.textOutlines ? this.hooks.textOutlines(n.text) : null);
        return this.texts.get(n)!;
    }

    // ── nodes ───────────────────────────────────────────────────────────────

    /** `n` as markup in its parent's space; `m` maps that space into the drawing's. */
    node(n: Node, m: Xform): string {
        if (isProjective(m)) return this.pixels(n, m, true);
        if (this.needsPixels(n)) return this.pixels(n, m);
        const own = mulX(m, n.transform);
        const attrs = matrixAttr(n.transform) + this.common(n, own);
        if (n.kind === "group") return this.group(n, own, attrs);
        const body = this.leaf(n, own);
        if (!body) return "";
        return attrs ? `<g${attrs}>${body}</g>` : body;
    }

    /** What SVG has no exact form for: drawn by the renderer instead. */
    private needsPixels(n: Node): boolean {
        if (isProjective(n.transform)) return true;
        if (n.effects?.length || n.kind === "ribbon") return true;
        if (paintRasters(n.fill) || paintRasters(n.stroke?.paint)) return true;
        if (n.stroke?.paint.kind === "image") return true;
        if (n.fill?.kind === "image" && (n.kind === "text" || n.kind === "compound" || !this.imageOf(n.fill.image))) return true;
        if (n.text?.runs.some((r) => paintRasters(r.paint) || r.paint?.kind === "image")) return true;
        // A letter part faded or blurred has no path of its own to carry it.
        if (n.text?.letters?.some((l) => (l.opacity > 0 && l.opacity < 1) || l.blur > 0)) return true;
        if (n.kind === "text" && !this.textOf(n) && this.options.text !== "text") return true;
        if (n.kind === "compound" && n.stroke && (n.members ?? []).some((mm) => memberOp(mm) !== "union")) return true;
        return false;
    }

    /** `inDrawing`: the markup lands in the drawing's own space, not in `m`'s. */
    private pixels(n: Node, m: Xform, inDrawing = false): string {
        const view = this.view;
        let b = this.bounds(n, m);
        if (isEmpty(b)) return "";
        // Effects reach past the content; the drawing's edge is as far as anything shows.
        if (n.effects?.length) b = outset(b, Math.max(24, 0.16 * Math.max(b[2] - b[0], b[3] - b[1])));
        b = [Math.max(b[0], view[0]), Math.max(b[1], view[1]), Math.min(b[2], view[0] + view[2]), Math.min(b[3], view[1] + view[3])];
        if (isEmpty(b) || b[2] - b[0] < 0.5 || b[3] - b[1] < 0.5) return "";
        const box: Box = [b[0], b[1], b[2] - b[0], b[3] - b[1]];
        const href = this.hooks.raster?.(n, m, box) ?? null;
        const back = inDrawing ? IDENTITY : inverse(m);
        if (!href || !back) {
            this.skipped++;
            return "";
        }
        this.rasterized++;
        return `<image${matrixAttr(back)} x="${num(box[0])}" y="${num(box[1])}" width="${num(box[2])}" height="${num(box[3])}" preserveAspectRatio="none" xlink:href="${esc(href)}"/>`;
    }

    /** Opacity, blend, a clip, a filter and leaf shadows, as attributes (defs written). */
    private common(n: Node, own: Xform): string {
        let a = "";
        if (n.opacity < 1) a += ` opacity="${num(n.opacity)}"`;
        const blend = n.blend === BLEND_LIGHT ? undefined : BLEND_CSS[n.blend];
        if (blend) a += ` style="mix-blend-mode:${blend}"`;
        if (n.clip) {
            const id = this.id("clip");
            const c = n.clip;
            const shape = c.path
                ? `<path d="${pathD(c.path)}"${c.evenOdd ? ` clip-rule="evenodd"` : ""}/>`
                : c.r > 0 ? `<rect x="${num(c.x)}" y="${num(c.y)}" width="${num(c.w)}" height="${num(c.h)}" rx="${num(c.r)}"/>`
                : `<rect x="${num(c.x)}" y="${num(c.y)}" width="${num(c.w)}" height="${num(c.h)}"/>`;
            this.defs.push(`<clipPath id="${id}">${shape}</clipPath>`);
            a += ` clip-path="url(#${id})"`;
        }
        const filter = this.filter(n);
        if (filter) a += ` filter="url(#${filter})"`;
        return a;
    }

    /** A group's blur or drop shadow, or a leaf's shadows, in Figma's own filter shape so it imports as effects. */
    private filter(n: Node): string | null {
        const shadows: Shadow[] = n.kind === "group" ? [] : n.shadows;
        const f = n.kind === "group" ? n.filter : undefined;
        if (!shadows.length && !f) return null;
        let region = EMPTY;
        if (n.kind === "group") for (const c of n.children) region = union(region, this.bounds(c, IDENTITY));
        else region = this.localBounds(n);
        if (isEmpty(region)) return null;
        if (f) region = outset(region, 3 * f.sigma + (f.kind === "dropShadow" ? Math.abs(f.dx) + Math.abs(f.dy) : 0));
        region = outset(region, 2);
        const id = this.id("filter");
        const parts: string[] = [`<feFlood flood-opacity="0" result="BackgroundImageFix"/>`];
        let last = "BackgroundImageFix";
        const drop = (s: { dx: number; dy: number; sigma: number; spread?: number; color: RGBA }, k: number) => {
            parts.push(`<feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/>`);
            const spread = s.spread ?? 0;
            if (spread) parts.push(`<feMorphology radius="${num(Math.abs(spread))}" operator="${spread > 0 ? "dilate" : "erode"}" in="SourceAlpha" result="effect${k}_dropShadow"/>`);
            parts.push(`<feOffset dx="${num(s.dx)}" dy="${num(s.dy)}"/>`);
            if (s.sigma > 0) parts.push(`<feGaussianBlur stdDeviation="${num(s.sigma)}"/>`);
            parts.push(`<feComposite in2="hardAlpha" operator="out"/>`);
            parts.push(`<feColorMatrix type="matrix" values="0 0 0 0 ${num(s.color[0])} 0 0 0 0 ${num(s.color[1])} 0 0 0 0 ${num(s.color[2])} 0 0 0 ${num(s.color[3])} 0"/>`);
            parts.push(`<feBlend mode="normal" in2="${last}" result="effect${k}_dropShadow"/>`);
            last = `effect${k}_dropShadow`;
        };
        shadows.forEach((s, i) => drop(s, i + 1));
        if (f?.kind === "dropShadow") drop(f, shadows.length + 1);
        parts.push(`<feBlend mode="normal" in="SourceGraphic" in2="${last}" result="shape"/>`);
        if (f?.kind === "blur") parts.push(`<feGaussianBlur stdDeviation="${num(f.sigma)}" result="effect_foregroundBlur"/>`);
        this.defs.push(`<filter id="${id}" x="${num(region[0])}" y="${num(region[1])}" width="${num(region[2] - region[0])}" height="${num(region[3] - region[1])}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">${parts.join("")}</filter>`);
        return id;
    }

    private group(n: Node, own: Xform, attrs: string): string {
        let kids = n.children;
        let maskAttr = "";
        if (n.mask && kids.length) {
            const [maskNode, ...rest] = kids;
            kids = rest;
            let region = EMPTY;
            for (const c of rest) region = union(region, this.bounds(c, IDENTITY));
            region = union(region, this.bounds(maskNode, IDENTITY));
            if (!isEmpty(region)) {
                region = outset(region, 2);
                const id = this.id("mask");
                const area = `x="${num(region[0])}" y="${num(region[1])}" width="${num(region[2] - region[0])}" height="${num(region[3] - region[1])}"`;
                let content = this.node(maskNode, own);
                const mode = n.mask;
                if (mode === "invertAlpha" || mode === "invertAlphaEroded" || mode === "invertLuminance") {
                    const inv = this.id("filter");
                    const values = mode === "invertLuminance"
                        ? "-0.2125 -0.7154 -0.0721 0 1 -0.2125 -0.7154 -0.0721 0 1 -0.2125 -0.7154 -0.0721 0 1 0 0 0 0 1"
                        : "0 0 0 -1 1 0 0 0 -1 1 0 0 0 -1 1 0 0 0 0 1";
                    this.defs.push(`<filter id="${inv}" ${area} filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${values}"/></filter>`);
                    content = `<g filter="url(#${inv})">${content}</g>`;
                }
                const type = mode === "alpha" || mode === "alphaDilated" ? ` style="mask-type:alpha"` : "";
                this.defs.push(`<mask id="${id}" ${area} maskUnits="userSpaceOnUse"${type}>${content}</mask>`);
                maskAttr = ` mask="url(#${id})"`;
            }
        }
        const body = paired(kids).map((c) => this.node(c, own)).join("");
        if (!body) return "";
        // A mask and a clip on one element: the clip on an outer group, so the mask's region is the clipped content's.
        return maskAttr ? `<g${attrs}><g${maskAttr}>${body}</g></g>` : attrs ? `<g${attrs}>${body}</g>` : body;
    }

    private leaf(n: Node, own: Xform): string {
        if (n.kind === "text") return this.text(n);
        if (n.kind === "compound") return this.compound(n, own);
        const fill = n.fill;
        if (fill?.kind === "image") return this.imageFill(n, fill) + (n.stroke ? this.shape(n, undefined, n.stroke) : "");
        return this.shape(n, fill, n.stroke);
    }

    /** A rect, ellipse or path element with `fill` and `stroke`. */
    private shape(n: Node, fill: Paint | undefined, stroke: StrokeStyle | undefined): string {
        const paint = this.paintAttrs(fill, stroke);
        if (paint === null) return "";
        if (n.kind === "rect") {
            const [a, b, c, d] = n.radii;
            if (a === b && b === c && c === d) {
                const r = Math.min(a, n.w / 2, n.h / 2);
                return `<rect width="${num(n.w)}" height="${num(n.h)}"${r > 0 ? ` rx="${num(r)}"` : ""}${paint}/>`;
            }
            return `<path d="${pathD(rectPath(0, 0, n.w, n.h, n.radii))}"${paint}/>`;
        }
        if (n.kind === "ellipse") return `<ellipse cx="${num(n.w / 2)}" cy="${num(n.h / 2)}" rx="${num(n.w / 2)}" ry="${num(n.h / 2)}"${paint}/>`;
        if (!n.path || !n.path.verbs.length) return "";
        return `<path d="${pathD(n.path)}"${n.evenOdd ? ` fill-rule="evenodd"` : ""}${paint}/>`;
    }

    /** An image paint: the image placed by its matrix, clipped to the shape (or a pattern, when it tiles). */
    private imageFill(n: Node, p: Extract<Paint, { kind: "image" }>): string {
        const href = this.imageOf(p.image)!;
        const { m, tile } = imageMatrix(p);
        const img = `<image width="${num(p.image.width)}" height="${num(p.image.height)}" preserveAspectRatio="none" xlink:href="${esc(href)}"/>`;
        const geometry = leafGeometry(n);
        if (!geometry) return "";
        if (tile === "repeat" || tile === "mirror") {
            const id = this.id("pattern");
            this.defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${num(p.image.width)}" height="${num(p.image.height)}" patternTransform="matrix(${m.map(num).join(" ")})">${img}</pattern>`);
            return `<path d="${pathD(geometry)}"${n.evenOdd ? ` fill-rule="evenodd"` : ""} fill="url(#${id})"/>`;
        }
        const id = this.id("clip");
        this.defs.push(`<clipPath id="${id}"><path d="${pathD(geometry)}"${n.evenOdd ? ` clip-rule="evenodd"` : ""}/></clipPath>`);
        return `<g clip-path="url(#${id})"><g${matrixAttr(m)}>${img}</g></g>`;
    }

    /**
     * A boolean result: one path when its members only add up (each wound the
     * same way, nonzero); otherwise its paint through a mask that folds the
     * members in order, as the renderer does: white adds, black cuts, black
     * outside a member intersects, and a difference-blended one excludes.
     */
    private compound(n: Node, own: Xform): string {
        const members = (n.members ?? []).map((m) => ({ m, path: memberPath(m) })).filter((x): x is { m: Member; path: PathData } => !!x.path && x.path.verbs.length > 0);
        if (!members.length) return "";
        if (members.every(({ m }) => memberOp(m) === "union" && !m.evenOdd)) {
            const d = members.map(({ path }) => pathD(winding(path) < 0 ? reversed(path) : path)).join("");
            const paint = this.paintAttrs(n.fill, n.stroke);
            return paint === null ? "" : `<path d="${d}"${paint}/>`;
        }
        let b = EMPTY;
        for (const { path } of members) b = union(b, pathBounds(path));
        b = outset(b, 1);
        const area = `x="${num(b[0])}" y="${num(b[1])}" width="${num(b[2] - b[0])}" height="${num(b[3] - b[1])}"`;
        const frame = `M${num(b[0])} ${num(b[1])}H${num(b[2])}V${num(b[3])}H${num(b[0])}Z`;
        const parts = members.map(({ m, path }) => {
            const d = pathD(path), rule = m.evenOdd ? ` fill-rule="evenodd"` : "";
            switch (memberOp(m)) {
                case "union": return `<path d="${d}"${rule} fill="#fff"/>`;
                case "cut": return `<path d="${d}"${rule} fill="#000"/>`;
                case "intersect": return `<path d="${frame}${d}" fill-rule="evenodd" fill="#000"/>`;
                case "exclude": return `<path d="${d}"${rule} fill="#fff" style="mix-blend-mode:difference"/>`;
            }
        });
        const id = this.id("mask");
        this.defs.push(`<mask id="${id}" ${area} maskUnits="userSpaceOnUse" style="mask-type:luminance"><rect ${area} fill="#000"/>${parts.join("")}</mask>`);
        const paint = this.paintAttrs(n.fill, undefined);
        return paint === null ? "" : `<rect ${area} mask="url(#${id})"${paint}/>`;
    }

    private text(n: Node): string {
        const spec = n.text!;
        if (this.options.text === "text") return this.textElements(n, spec);
        const t = this.textOf(n);
        if (!t) return "";
        const out: string[] = [];
        for (const { run, path } of t.runs) {
            if (!path.verbs.length) continue;
            const own = spec.runs[run]?.paint;
            const attrs = n.stroke
                ? this.paintAttrs(undefined, { ...n.stroke, paint: own ?? n.stroke.paint })
                : this.paintAttrs(own ?? n.fill ?? { kind: "solid", color: [0, 0, 0, 1] }, undefined);
            if (attrs !== null) out.push(`<path d="${pathD(path)}"${attrs}/>`);
        }
        return out.join("");
    }

    /** Lines as `<text>`, each run a `<tspan>` in its own face, placed where the shaper put the line. */
    private textElements(n: Node, spec: TextSpec): string {
        const t = this.textOf(n);
        const joined = spec.runs.map((r) => r.text).join("");
        const lines = t?.lines.length ? t.lines : [{ start: 0, end: joined.length, left: -(spec.width ?? 0) / 2, baseline: 0, width: 0 }];
        const starts: number[] = [];
        let at = 0;
        for (const r of spec.runs) {
            starts.push(at);
            at += r.text.length;
        }
        const scale = spec.runs.length === 1 && t ? t.size / spec.runs[0].size : 1;
        const out: string[] = [];
        for (const line of lines) {
            const spans: string[] = [];
            spec.runs.forEach((r, i) => {
                const s = Math.max(line.start, starts[i]), e = Math.min(line.end, starts[i] + r.text.length);
                if (e <= s) return;
                const text = joined.slice(s, e).replace(/\n/g, "");
                if (!text) return;
                const paint = n.stroke ? this.paintAttrs(undefined, { ...n.stroke, paint: r.paint ?? n.stroke.paint }) : this.paintAttrs(r.paint ?? n.fill ?? { kind: "solid", color: [0, 0, 0, 1] }, undefined);
                if (paint === null) return;
                const face = [
                    `font-family="${esc(r.family)}"`, `font-size="${num(r.size * scale)}"`,
                    r.weight && r.weight !== 400 ? `font-weight="${num(r.weight)}"` : "",
                    r.italic ? `font-style="italic"` : "",
                    r.letterSpacing ? `letter-spacing="${num(r.letterSpacing)}"` : "",
                    r.decoration ? `text-decoration="${r.decoration === "underline" ? "underline" : "line-through"}"` : "",
                ].filter(Boolean).join(" ");
                spans.push(`<tspan ${face}${paint}>${esc(text)}</tspan>`);
            });
            if (spans.length) out.push(`<text xml:space="preserve" x="${num(line.left)}" y="${num(line.baseline)}">${spans.join("")}</text>`);
        }
        return out.join("");
    }

    // ── paints ──────────────────────────────────────────────────────────────

    /** ` fill=… stroke=…`; null when neither paints anything. */
    private paintAttrs(fill: Paint | undefined, stroke: StrokeStyle | undefined): string | null {
        const f = fill ? this.paint(fill, "fill") : null;
        const s = stroke && stroke.width > 0 ? this.paint(stroke.paint, "stroke") : null;
        if (!f && !s) return null;
        let a = f ?? ` fill="none"`;
        if (s && stroke) {
            a += s + ` stroke-width="${num(stroke.width)}"`;
            if (stroke.join && stroke.join !== "miter") a += ` stroke-linejoin="${stroke.join}"`;
            if (stroke.cap && stroke.cap !== "butt") a += ` stroke-linecap="${stroke.cap}"`;
            if ((stroke.join ?? "miter") === "miter" && stroke.miter !== undefined && stroke.miter !== 4) a += ` stroke-miterlimit="${num(stroke.miter)}"`;
            if (stroke.dash?.length) a += ` stroke-dasharray="${stroke.dash.map(num).join(" ")}"`;
            if (stroke.dashPhase) a += ` stroke-dashoffset="${num(stroke.dashPhase)}"`;
        }
        return a;
    }

    /** One paint as `fill`/`stroke` attributes; null when it draws nothing. */
    private paint(p: Paint, attr: "fill" | "stroke"): string | null {
        if (p.kind === "solid") {
            if (!(p.color[3] > 0)) return null;
            return ` ${attr}="${hex(p.color)}"${p.color[3] < 1 ? ` ${attr}-opacity="${num(p.color[3])}"` : ""}`;
        }
        if (p.kind === "linear" || p.kind === "radial") {
            if (!p.stops.some((s) => s.color[3] > 0)) return null;
            const id = this.id("paint");
            const stops = p.stops.map((s) => `<stop offset="${num(s.offset)}" stop-color="${hex(s.color)}"${s.color[3] < 1 ? ` stop-opacity="${num(s.color[3])}"` : ""}/>`).join("");
            const spread = p.tile === "repeat" ? ` spreadMethod="repeat"` : p.tile === "mirror" ? ` spreadMethod="reflect"` : "";
            this.defs.push(p.kind === "linear"
                ? `<linearGradient id="${id}" x1="${num(p.from[0])}" y1="${num(p.from[1])}" x2="${num(p.to[0])}" y2="${num(p.to[1])}" gradientUnits="userSpaceOnUse"${spread}>${stops}</linearGradient>`
                : `<radialGradient id="${id}" cx="${num(p.center[0])}" cy="${num(p.center[1])}" r="${num(p.radius)}" gradientUnits="userSpaceOnUse"${spread}>${stops}</radialGradient>`);
            return ` ${attr}="url(#${id})"`;
        }
        return null;
    }

    private imageOf(asset: ImageAsset): string | null {
        if (asset.scene3d || asset.surface || !asset.source) return null;
        if (!this.images.has(asset)) this.images.set(asset, this.hooks.imageHref?.(asset) ?? null);
        return this.images.get(asset)!;
    }
}

const sameXform = (a: Xform, b: Xform) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Plain: nothing but its paint differs from a sibling drawing the same outline. */
const plain = (n: Node) => n.opacity === 1 && n.blend === "normal" && !n.clip && !n.filter && !n.shadows.length && !n.effects?.length && !n.children.length;

/**
 * A fill-only leaf followed by a stroke-only one round the same outline (how
 * the adapter draws a shape with both) as one leaf with both, so a design tool
 * gets one layer with a fill and a stroke.
 */
function paired(kids: Node[]): Node[] {
    const out: Node[] = [];
    for (let i = 0; i < kids.length; i++) {
        const a = kids[i], b = kids[i + 1];
        if (b && a.kind === b.kind && (a.kind === "rect" || a.kind === "ellipse" || a.kind === "path") && a.fill && !a.stroke && b.stroke && !b.fill
            && plain(a) && plain(b) && sameXform(a.transform, b.transform) && a.w === b.w && a.h === b.h && a.radii.every((r, k) => r === b.radii[k])
            && a.path === b.path && a.evenOdd === b.evenOdd) {
            out.push(Object.assign(Object.create(Object.getPrototypeOf(a)) as Node, a, { stroke: b.stroke }));
            i++;
        } else out.push(a);
    }
    return out;
}

function scaleOf(m: Xform): number {
    return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
}

/** `parts` as one SVG document. */
export function partsToSvg(parts: readonly SvgPart[], hooks: SvgHooks = {}, options: SvgOptions = {}): SvgResult {
    let view = options.viewBox;
    const texts = new Map<Node, TextOutlines | null>();
    if (!view) {
        const measure = new Writer(hooks, options, [-1e9, -1e9, 2e9, 2e9], texts);
        let b = EMPTY;
        for (const p of parts) b = union(b, measure.bounds(p.node, p.transform));
        if (isEmpty(b)) b = [0, 0, 0, 0];
        // Whole pixels, so a pasted drawing lands on the grid it was cut from.
        const x0 = Math.floor(b[0]), y0 = Math.floor(b[1]);
        view = [x0, y0, Math.max(1, Math.ceil(b[2]) - x0), Math.max(1, Math.ceil(b[3]) - y0)];
    }
    const w = new Writer(hooks, options, view, texts);
    const body = parts.map((p) => {
        const inner = w.node(p.node, p.transform);
        // A projective part lands as pixels already in the drawing's space.
        return inner && !isProjective(p.transform) ? (isIdentity(p.transform) ? inner : `<g${matrixAttr(p.transform)}>${inner}</g>`) : inner;
    }).join("");
    const [x, y, vw, vh] = view;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${num(vw)}" height="${num(vh)}" viewBox="${num(x)} ${num(y)} ${num(vw)} ${num(vh)}" fill="none">${w.defsMarkup()}${body}</svg>`;
    return { svg, viewBox: view, rasterized: w.rasterized, skipped: w.skipped };
}
