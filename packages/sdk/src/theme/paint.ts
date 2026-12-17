import { colorOps, type NormalizedColor } from "@motionscript/core/sdk";

/** `var(--name, fallback)`, as `themeColor` writes a kit default. */
const TOKEN = /^var\(\s*--([\w-]+)\s*(?:,\s*(.+?))?\s*\)$/i;
/** A Tailwind-style opacity suffix (`accent/50`), only outside parentheses. */
const SUFFIX = /^([^()]*[^/()])\/\s*([\d.]+)%?$/;

/** A paint string taken apart: the theme colour it names (if any), its literal fallback, and the opacity a `/N` suffix gives it. */
export interface PaintRef {
    /** The colour id it names, when it names one of `colorIds`. */
    token?: string;
    /** What it reads as without the theme: a literal, or a `var()`'s fallback. */
    literal?: string;
    opacity: number;
}

/**
 * How `value` paints against a theme whose colour ids are `colorIds`: a name (`accent`, `accent/50`), a
 * `var(--accent, #e96767)` (the name when the theme has it, else its fallback), or a literal colour. `undefined`
 * when it is none of these.
 */
export function paintRef(value: string, colorIds: ReadonlySet<string>): PaintRef | undefined {
    const str = value.trim().toLowerCase();
    const token = TOKEN.exec(str);
    if (token) {
        if (colorIds.has(token[1])) return { token: token[1], opacity: 1 };
        return token[2] !== undefined ? paintRef(token[2], colorIds) : undefined;
    }
    const suffix = str.includes("(") ? null : SUFFIX.exec(str);
    const bare = suffix ? suffix[1].trim() : str;
    const opacity = suffix ? Math.max(0, Math.min(1, Number(suffix[2]) / 100)) : 1;
    if (colorIds.has(bare)) return { token: bare, opacity: Number.isFinite(opacity) ? opacity : 1 };
    return colorOps.literal(str) ? { literal: str, opacity: 1 } : undefined;
}

/** `value` as `[r, g, b, a]` (0–1) against `colors` (a compiled theme's colours), or `null` when it is no colour. */
export function paintColor(value: string, colors: Readonly<Record<string, string>>): NormalizedColor | null {
    const ref = paintRef(value, new Set(Object.keys(colors)));
    if (!ref) return null;
    if (ref.token !== undefined) {
        const base = colorOps.literal(colors[ref.token]);
        return base && [base[0], base[1], base[2], base[3] * ref.opacity];
    }
    return colorOps.literal(ref.literal!);
}

/** `top` laid over `bottom` (straight alpha), opaque when `bottom` is. */
export function composite(top: NormalizedColor, bottom: NormalizedColor): NormalizedColor {
    const a = top[3] + bottom[3] * (1 - top[3]);
    if (a === 0) return [0, 0, 0, 0];
    const mix = (i: number) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a;
    return [mix(0), mix(1), mix(2), a];
}

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** WCAG 2 relative luminance of an sRGB colour (alpha ignored). */
export function relativeLuminance(color: NormalizedColor): number {
    return 0.2126 * linear(color[0]) + 0.7152 * linear(color[1]) + 0.0722 * linear(color[2]);
}

/** The WCAG 2 contrast ratio of two colours, 1 to 21 (alpha ignored: composite first). */
export function contrastRatio(a: NormalizedColor, b: NormalizedColor): number {
    const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

function oklab(color: NormalizedColor): [number, number, number] {
    const [r, g, b] = [linear(color[0]), linear(color[1]), linear(color[2])];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
}

/**
 * How far apart two colours look: the Euclidean distance in OKLab (alpha ignored), 0 for the same colour and about
 * 1 for black and white. About 0.02 is the smallest difference most people see.
 */
export function colorDistance(a: NormalizedColor, b: NormalizedColor): number {
    const [p, q] = [oklab(a), oklab(b)];
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Keys whose strings are paints: `fill`, `stroke`, `color`, `gridFill`, `labelColor`, `shadow`… */
const PAINT_KEY = /fill|stroke|colou?r|background|shadow|tint|glow|ink|paint/i;
/** Keys under a paint key that hold no paint. */
const NOT_PAINT = /^(?:rule|fillrule|mode|kind|type|src|fit|blend|blendmode|cap|join|align|id|name|text)$/i;

/**
 * Every string under `props` that paints: values under a paint-like key (`fill`, `stroke`, `gridFill`,
 * `labelColor`…, gradient stops included) that are a colour literal, a `var()` or a token-like name. `at` prefixes
 * each path (`props` gives `props.fill`, `props.stroke.fill`). For a host feeding {@link checkThemeRules}.
 */
export function paintsOf(props: unknown, at = "props"): Array<{ at: string; value: string }> {
    const out: Array<{ at: string; value: string }> = [];
    const walk = (value: unknown, where: string, painted: boolean, key: string) => {
        if (typeof value === "string") {
            if (!painted || NOT_PAINT.test(key)) return;
            const str = value.trim();
            if (TOKEN.test(str) || colorOps.literal(str) || /^[a-z][a-z0-9_-]*(?:\/[\d.]+%?)?$/i.test(str)) out.push({ at: where, value });
        } else if (Array.isArray(value)) {
            value.forEach((v, i) => walk(v, `${where}[${i}]`, painted, key));
        } else if (value && typeof value === "object") {
            for (const [k, v] of Object.entries(value)) walk(v, `${where}.${k}`, painted || PAINT_KEY.test(k), k);
        }
    };
    walk(props, at, false, "");
    return out;
}
