// A text node's glyphs as path data, laid out by the shaper the renderer draws
// with (ms-text's `text_outlines`), so exported text sits where it is drawn.

import { letterWords, VERB, type PathData, type TextSpec } from "../doc";

/** The part of ms-text this needs (the WASM `MsText`). */
export interface OutlineShaper {
    text_outlines(
        text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number,
        align: number, valign: number, wrap: boolean, width: number, height: number, decorations: Uint8Array, path: Float32Array,
        letters: Float32Array,
    ): Float32Array;
}

export interface TextLine {
    /** UTF-16 offsets into the joined runs' text. */
    start: number;
    end: number;
    left: number;
    baseline: number;
    width: number;
}

/** Block-local, y down: the node's own space. */
export interface TextOutlines {
    /** The size a single-run block draws at (autofit resolved). */
    size: number;
    lines: TextLine[];
    /** Per source run: its glyphs, and its underline or line-through bar. */
    runs: { run: number; path: PathData }[];
}

// As backend-wgpu writes OP_TEXT.
const ALIGN = { left: 0, right: 1, center: 2, justify: 3 } as const;
const VALIGN = { top: 0, center: 1, bottom: 2 } as const;

export function textOutlines(shaper: OutlineShaper, spec: TextSpec): TextOutlines | null {
    if (!spec.runs.length) return null;
    const families: string[] = [];
    const runs: number[] = [];
    let text = "";
    for (const r of spec.runs) {
        let fi = families.indexOf(r.family);
        if (fi < 0) fi = families.push(r.family) - 1;
        text += r.text;
        runs.push(r.text.length, r.size, r.weight ?? 400, r.italic ? 1 : 0, r.letterSpacing ?? 0, fi);
    }
    // Only a lone run has a size of the block's own; the renderer fits the rest.
    const size = spec.fontSize === "autofit" || spec.runs.length > 1 ? NaN : spec.runs[0].size;
    const decorations = Uint8Array.from(spec.runs, (r) => (r.decoration === "underline" ? 1 : r.decoration === "lineThrough" ? 2 : 0));
    const flat = shaper.text_outlines(
        text, new Float32Array(runs), families.join("\n"), size, spec.minFontSize ?? 0, spec.lineHeight ?? 0,
        ALIGN[spec.align ?? "center"], VALIGN[spec.verticalAlign ?? "center"], !!spec.wrap, spec.width ?? 0, spec.height ?? 0,
        decorations, spec.path ? polyline(spec.path) : new Float32Array(0),
        Float32Array.from((spec.letters ?? []).flatMap(letterWords)),
    );
    return decode(flat);
}

export function decode(flat: Float32Array): TextOutlines | null {
    if (flat.length < 3) return null;
    let k = 0;
    const size = flat[k++];
    const lines: TextLine[] = [];
    for (let n = flat[k++]; n > 0; n--) {
        lines.push({ start: flat[k], end: flat[k + 1], left: flat[k + 2], baseline: flat[k + 3], width: flat[k + 4] });
        k += 5;
    }
    const runs: TextOutlines["runs"] = [];
    for (let n = flat[k++]; n > 0; n--) {
        const run = flat[k], verbs = flat[k + 1], points = flat[k + 2];
        k += 3;
        const path: PathData = { verbs: Uint8Array.from(flat.subarray(k, k + verbs)), points: Float32Array.from(flat.subarray(k + verbs, k + verbs + points * 2)) };
        k += verbs + points * 2;
        runs.push({ run, path });
    }
    return { size, lines, runs };
}

/** A path as polylines, contours split by a NaN pair: what text on a path is placed along. Curves take steps of about 2 units, or `curve` steps each. */
export function polyline(d: PathData, curve?: number): Float32Array {
    const out: number[] = [];
    const p = d.points;
    let k = 0, x = 0, y = 0, sx = 0, sy = 0;
    const steps = (len: number) => curve ?? Math.max(2, Math.min(64, Math.ceil(len / 2)));
    for (const v of d.verbs) {
        if (v === VERB.move) {
            if (out.length) out.push(NaN, NaN);
            x = sx = p[k++]; y = sy = p[k++];
            out.push(x, y);
        } else if (v === VERB.line) {
            x = p[k++]; y = p[k++];
            out.push(x, y);
        } else if (v === VERB.quad) {
            const [cx, cy, ex, ey] = [p[k++], p[k++], p[k++], p[k++]];
            const n = steps(Math.hypot(cx - x, cy - y) + Math.hypot(ex - cx, ey - cy));
            for (let i = 1; i <= n; i++) {
                const t = i / n, u = 1 - t;
                out.push(u * u * x + 2 * u * t * cx + t * t * ex, u * u * y + 2 * u * t * cy + t * t * ey);
            }
            x = ex; y = ey;
        } else if (v === VERB.cubic) {
            const [c1x, c1y, c2x, c2y, ex, ey] = [p[k++], p[k++], p[k++], p[k++], p[k++], p[k++]];
            const n = steps(Math.hypot(c1x - x, c1y - y) + Math.hypot(c2x - c1x, c2y - c1y) + Math.hypot(ex - c2x, ey - c2y));
            for (let i = 1; i <= n; i++) {
                const t = i / n, u = 1 - t;
                out.push(
                    u * u * u * x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex,
                    u * u * u * y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey,
                );
            }
            x = ex; y = ey;
        } else if (v === VERB.close) {
            out.push(sx, sy);
            x = sx; y = sy;
        }
    }
    return new Float32Array(out);
}
