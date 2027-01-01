import { activeTheme, type Color, type NormalizedColor, type ThemeScope } from "../fill/color/parser";
import { colorOps } from "../fill/lerp";
import { unreadShaderFile } from "../shaders/source";

/**
 * How a colour becomes a surface: a WGSL function that takes a colour, the light on it and where it is on the
 * object, and gives the colour drawn. One function shades a 2D shape and a 3D mesh alike.
 */
export interface FinishDefinition {
    /** WGSL defining `fn finish(f: Finish) -> vec4f`, straight display colour and alpha. Hoist it: it is the program's identity. */
    source: string;
    /** The dark it draws with, `f.ink`. Default near black. */
    ink?: Color;
    /** What shows where nothing is laid, `f.paper`. Default white. */
    paper?: Color;
    /** Scales the texture, `f.size`. Default 1. */
    size?: number;
    /** How strongly it shows, `f.strength`. Default 1. */
    strength?: number;
    /** Where the light on a flat shape comes from, in degrees counter-clockwise from the right. Default 135, the upper left. A 3D surface takes its scene's light. */
    light?: number;
    /** The weight of the outline drawn round a 3D mesh, in pixels; 0 (the default) draws none. A 2D shape has its stroke. */
    outline?: number;
}

/** One of the theme's finishes by name, that finish with some fields changed, one of its own, or `null` for none. */
export type Finish = string | (Partial<FinishDefinition> & { name?: string; file?: string }) | null | undefined;

export interface FinishResolved {
    readonly source: string;
    readonly ink: NormalizedColor;
    readonly paper: NormalizedColor;
    readonly size: number;
    readonly strength: number;
    readonly light: number;
    readonly outline: number;
}

const INK: NormalizedColor = [0.09, 0.09, 0.11, 1];
const PAPER: NormalizedColor = [1, 1, 1, 1];

const finite = (value: unknown, fallback: number, min = -Infinity) =>
    (typeof value === "number" && Number.isFinite(value) ? Math.max(min, value) : fallback);

const isResolved = (value: object): value is FinishResolved => Array.isArray((value as FinishResolved).ink) && Array.isArray((value as FinishResolved).paper);

const unknownNames = new WeakMap<ThemeScope, Set<string>>();

function named(name: string, theme: ThemeScope): FinishDefinition | undefined {
    const found = theme.finishes.get(name.toLowerCase());
    if (found) return found as FinishDefinition;
    const told = unknownNames.get(theme) ?? new Set<string>();
    unknownNames.set(theme, told);
    if (!told.has(name)) {
        told.add(name);
        console.warn(`[finish] The theme has no finish "${name}"${theme.finishes.size ? ` (it has ${[...theme.finishes.keys()].join(", ")})` : ""}; the plain colour is drawn.`);
    }
    return undefined;
}

function resolve(value: Finish): FinishResolved | null {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "object" && isResolved(value)) return value;
    const theme = activeTheme();
    const name = typeof value === "string" ? value : value.name;
    const own = typeof value === "string" ? undefined : value;
    const base = name === undefined ? undefined : named(name, theme);
    const at: Partial<FinishDefinition> = { ...base };
    for (const [key, field] of Object.entries(own ?? {})) if (field !== undefined && key !== "name") (at as Record<string, unknown>)[key] = field;
    if (own?.file !== undefined && own.source === undefined) throw new TypeError(unreadShaderFile("A finish", own.file));
    if (typeof at.source !== "string" || at.source.trim() === "") return null;
    return {
        source: at.source,
        ink: at.ink === undefined ? INK : colorOps.resolve(at.ink),
        paper: at.paper === undefined ? PAPER : colorOps.resolve(at.paper),
        size: finite(at.size, 1, 0.01),
        strength: finite(at.strength, 1, 0),
        light: finite(at.light, 135),
        outline: finite(at.outline, 0, 0),
    };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export const finishOps = {
    resolve,
    /** Numbers and colours move; the source snaps halfway, there being nothing between two programs. */
    lerp(from: FinishResolved | null, to: FinishResolved | null, t: number): FinishResolved | null {
        if (!from || !to || from.source !== to.source) return t < 0.5 ? from : to;
        return {
            source: to.source,
            ink: colorOps.lerp(from.ink, to.ink, t),
            paper: colorOps.lerp(from.paper, to.paper, t),
            size: mix(from.size, to.size, t),
            strength: mix(from.strength, to.strength, t),
            light: mix(from.light, to.light, t),
            outline: mix(from.outline, to.outline, t),
        };
    },
};

/** What a finish is given, and the helpers it may call. Shared by the fill and the surface, so a finish is written once. */
export const FINISH_LIBRARY = `
struct Finish {
    // The paint's own colour, as the palette gives it (display values, 0 to 1).
    color: vec3f,
    ink: vec3f,
    paper: vec3f,
    // The light arriving: 1 facing it, 0 along the shade's edge, -1 turned away.
    light: f32,
    // 1 seen head on, 0 at the rim of a round form. Always 1 on a flat shape.
    facing: f32,
    // Pixels in from the drawn edge; large where no edge is near.
    edge: f32,
    // Where this is on the object, in the object's own units, and the direction it faces there.
    at: vec3f,
    normal: vec3f,
    // The object's units one picture pixel covers here: what keeps a texture near one size on screen.
    px: f32,
    // Where this is on the page, in picture pixels.
    page: vec2f,
    // Half a device pixel's worth of softening, in picture pixels.
    soft: f32,
    size: f32,
    strength: f32,
    time: f32,
    // 1 on a 3D surface, 0 on a flat shape.
    solid: f32,
    // 1 where the surface is a plane (a flat shape, a box's face), 0 where it curves.
    plane: f32,
}
// Each step as rounded to 32 bits, for every card to agree.
fn fx_exact(v: vec3f) -> vec3f { return bitcast<vec3f>(min(bitcast<vec3u>(v), vec3u(0xff7fffffu))); }
fn fx_hash(p: vec3f) -> f32 {
    let q = fract(fx_exact(fx_exact(p) * vec3f(0.1031, 0.1030, 0.0973)));
    let m = fx_exact(q * fx_exact(q.yxz + 33.33));
    let r = fx_exact(q + fx_exact(vec3f(fx_exact(vec3f(m.x + m.y)).x + m.z)));
    return fract(fx_exact(vec3f(fx_exact(vec3f(r.x + r.y)).x * r.z)).x);
}
/** Smooth noise, 0 to 1, one lump per unit. */
fn lumps(p: vec3f) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let a = mix(mix(fx_hash(i), fx_hash(i + vec3f(1.0, 0.0, 0.0)), w.x), mix(fx_hash(i + vec3f(0.0, 1.0, 0.0)), fx_hash(i + vec3f(1.0, 1.0, 0.0)), w.x), w.y);
    let b = mix(mix(fx_hash(i + vec3f(0.0, 0.0, 1.0)), fx_hash(i + vec3f(1.0, 0.0, 1.0)), w.x), mix(fx_hash(i + vec3f(0.0, 1.0, 1.0)), fx_hash(i + vec3f(1.0, 1.0, 1.0)), w.x), w.y);
    return mix(a, b, w.z);
}
/** Lumps with finer ones inside them, 0 to 1. */
fn blotches(p: vec3f, octaves: i32) -> f32 {
    var sum = 0.0;
    var a = 0.5;
    var total = 0.0;
    var q = p;
    for (var i = 0; i < octaves; i++) {
        sum += lumps(q + 200.0) * a;
        total += a;
        a *= 0.55;
        q *= 2.0;
    }
    return clamp((sum / total - 0.5) * 1.9 + 0.5, 0.0, 1.0);
}
/** Blotches fixed to the object, their lumps held near \`wide\` pixels however near it is: 0 to 1. */
fn grain(f: Finish, wide: f32) -> f32 {
    let level = log2(max(f.px * wide * f.size, 1e-6));
    let l = floor(level);
    let w = smoothstep(0.0, 1.0, level - l);
    let a = blotches(f.at / exp2(l), 4);
    let b = blotches(f.at / exp2(l + 1.0), 4);
    return clamp((mix(a, b, w) - 0.5) / sqrt(w * w + (1.0 - w) * (1.0 - w)) * 0.9 + 0.5, 0.0, 1.0);
}
/** Lines across \`across\` (a coordinate in the object's units), near \`gap\` pixels apart and \`wide\` pixels thick: 1 on a line. New ones grow between the old as it nears. */
fn lines(f: Finish, across: f32, gap: f32, wide: f32) -> f32 {
    let level = log2(max(f.px * gap * f.size, 1e-6));
    let l = floor(level);
    let step = exp2(l);
    let t = across / step;
    let k = floor(t);
    let odd = abs(k - 2.0 * floor(k / 2.0));
    let half_wide = 0.5 * wide * mix(1.0, 1.0 - smoothstep(0.25, 0.85, level - l), odd);
    let off = abs(fract(t) - 0.5) * step / max(f.px, 1e-9);
    return (1.0 - smoothstep(half_wide - f.soft, half_wide + f.soft, off)) * smoothstep(0.05, 0.3, half_wide);
}
/** The object's own coordinate to rule lines across: up a round form or an upright face, and over a face that lies flat. */
fn upward(f: Finish) -> f32 {
    return select(f.at.y, f.at.z, f.plane > 0.5 && abs(f.normal.y) > 0.8);
}
fn turned(p: vec2f, angle: f32) -> vec2f {
    let c = cos(angle);
    let s = sin(angle);
    return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}
/** A printer's dots on the page, \`gap\` pixels apart: 1 inside a dot, dots growing to a solid as \`much\` goes 0 to 1. */
fn dots(f: Finish, gap: f32, much: f32) -> f32 {
    let g = gap * f.size;
    let cell = fract(turned(f.page / g, 0.7)) - 0.5;
    let s = f.soft / g + 0.03;
    return (1.0 - smoothstep(-s, s, length(cell) - much * 0.74)) * step(0.001, much);
}
/** A see-through paint laid over another: \`much\` 0 leaves it bare. */
fn glaze(under: vec3f, pigment: vec3f, much: f32) -> vec3f {
    return under * mix(vec3f(1.0), pigment, clamp(much, 0.0, 1.35));
}
`;
