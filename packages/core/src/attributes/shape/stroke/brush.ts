import { shaderText, type ShaderCode } from "@/attributes/shape/shaders/source";
import type { AttributeOps } from '@/attributes/shared/operators';
import type { Fill } from '../fill/chain';
import type { FillResolved } from '../fill/union';
import type { PathData } from '@/render/descriptors/path';
import type { ShaderTexture } from '../fill/implementations/shader';
import type { ShaderUniform, ShaderUniformRecord } from '../shaders/uniforms';
import { fillOps } from '../fill/registry';
import type { BrushShader } from '../shaders/pack';
import type { AssetScope } from '@/assets/scope';
import { normalizeUniforms } from '../shaders/uniforms';
import { resolveShaderProperties, type ShaderPropertyValues } from '../shaders/resolve';

/** A piece of a brush's artwork: an outline, painted with its own fill or, where it has none, the stroke's. */
export interface BrushArt {
    data: PathData;
    fill?: Fill;
}

/** Vector artwork: one outline in the stroke's fill, or pieces laid over each other. Its bounds are fitted to the stroke: +x runs along the path. */
export type BrushShape = PathData | readonly BrushArt[];

/** What every brush with randomness takes. */
interface Seeded {
    /** The randomness, the same wherever and whenever it is drawn. */
    seed?: number;
    /** How many times a second the seed steps on, for a hand-drawn shimmer. `0` (default) holds still. */
    boil?: number;
}

/** Artwork for a brush: vector `shape`, or an image `src`. */
interface Artwork {
    shape?: BrushShape;
    src?: string;
    /** Paint an image's alpha with the stroke's fill instead of its own colours. Default `false`. */
    tint?: boolean;
}

/** A flat oval tip held at an angle, so the width follows the direction of travel. */
export interface NibBrushProp {
    type: 'nib';
    /** Degrees the tip is held at, counter-clockwise from horizontal. Default `40`. */
    angle?: number;
    /** The tip's thickness over its length. Default `0.2`. */
    ratio?: number;
}

/** The path pushed aside by noise, so a perfect shape looks sketched. */
export interface RoughBrushProp extends Seeded {
    type: 'rough';
    /** How far the line strays, px. Default `3`. */
    amplitude?: number;
    /** The length of one wobble along the path, px. Default `32`. */
    wavelength?: number;
    /** Times the line is drawn, each with its own wobble. Default `1`. */
    passes?: number;
}

/** One piece of artwork stretched over the whole path and bent along it. */
export interface StretchBrushProp extends Artwork {
    type: 'stretch';
    /** Lay the artwork from the path's end to its start. */
    reverse?: boolean;
}

/** Artwork repeated along the path and bent to follow it; the tile is fitted to a whole number of repeats. */
export interface PatternBrushProp extends Artwork {
    type: 'pattern';
    /** Space between tiles, in tile lengths; negative overlaps them. Default `0`. */
    gap?: number;
}

/** Copies sprinkled near the path. */
export interface ScatterBrushProp extends Artwork, Seeded {
    type: 'scatter';
    /** Distance between copies, as a multiple of `weight`. Default `0.5`. */
    gap?: number;
    /** A copy's longest side, as a multiple of `weight`. Default `0.5`. */
    size?: number;
    /** How wide a band copies land in, as a multiple of `weight`. Default `1`. */
    spread?: number;
    /** 0–1: how much copies differ in size. Default `0`. */
    sizeJitter?: number;
    /** Degrees a copy may turn either way. Default `0`. */
    angleJitter?: number;
    /** Degrees every copy is turned from the path's direction. Default `0`. */
    rotation?: number;
    /** 0–1: how much copies differ in lightness. Default `0`. */
    colorJitter?: number;
}

/** The tips a {@link StampBrushProp} has built in. Anything else is an image's path. */
export type StampTip = 'round' | 'soft' | 'rough' | 'chalk';

/** The paper textures a grain has built in. Anything else is an image's path. */
export type StampGrain = 'paper' | 'canvas';

export interface GrainProp {
    src: StampGrain | (string & {});
    /** Magnification of the texture. Default `1`. */
    scale?: number;
    /** 0–1: how much of the mark the paper keeps. Default `1`. */
    depth?: number;
    /** Where the texture is fixed: to the paper, or to the tip, which drags it into streaks. Default `'paper'`. */
    anchor?: 'paper' | 'tip';
}

/** A small tip printed again and again along the path: airbrush, pencil, charcoal. */
export interface StampBrushProp extends Seeded {
    type: 'stamp';
    /** Default `'round'`. */
    tip?: StampTip | (string & {});
    /** Distance between prints, as a share of the tip. Default `0.1`. */
    spacing?: number;
    /** 0–1: how much paint one print lays down. Default `1`. */
    flow?: number;
    /** How far prints stray from the path, as a multiple of `weight`. Default `0`. */
    scatter?: number;
    /** 0–1: how much prints differ in size. Default `0`. */
    sizeJitter?: number;
    /** Degrees a print may turn either way. Default `180`. */
    angleJitter?: number;
    grain?: GrainProp | GrainProp['src'] | null;
    /** 0–1: how much the {@link WidthProfile} drives a print's size and its flow. Default `{ size: 1, flow: 0 }`. */
    pressure?: { size?: number; flow?: number };
}

/** Hairs that each leave their own trail and run dry at their own time. */
export interface BristleBrushProp extends Seeded {
    type: 'bristle';
    /** How many hairs. Default `40`. */
    count?: number;
    /** 0–1: how much paint the hairs hold; `1` reaches the end of the path. Default `0.8`. */
    load?: number;
    /** 0–1: how much hairs differ in shade and thickness. Default `0.3`. */
    variation?: number;
}

/** A translucent wash: a soft wandering edge, darker where pigment gathers. */
export interface WashBrushProp extends Seeded {
    type: 'wash';
    /** 0–1: how dark the edge dries. Default `0.5`. */
    edge?: number;
    /** 0–1: how unevenly the wash pools. Default `0.4`. */
    pooling?: number;
    /** How far the edge wanders, as a multiple of `weight`. Default `0.12`. */
    bleed?: number;
    /** 0–1: pigment caught in the paper. Default `0.3`. */
    grain?: number;
}

/**
 * A brush written in WGSL. The source defines `fn brush(in: BrushIn) -> vec4f` returning premultiplied rgba; `in`
 * carries the place on the stroke (`along` 0–1, `across` -1–1, `distance` px, `pressure`, `tilt`), the stroke's own `paint` at
 * that pixel, and `struct Params` uniforms are `u`. As a shader fill's, `source` is the compile-cache key.
 */
export interface ShaderBrushProp extends Seeded {
    type: 'shader';
    source: string;
    contract?: number;
    /** The shader pack it was built from; carried, not read. */
    shaderId?: string;
    uniforms?: ShaderUniformRecord | readonly ShaderUniform[];
    textures?: readonly ShaderTexture[];
    /** How far past the stroke's width the brush may draw, as a multiple of it. Default `0`. */
    reach?: number;
}

export type BrushProp =
    | NibBrushProp
    | RoughBrushProp
    | StretchBrushProp
    | PatternBrushProp
    | ScatterBrushProp
    | StampBrushProp
    | BristleBrushProp
    | WashBrushProp
    | ShaderBrushProp;

export type BrushType = BrushProp['type'];

interface SeededResolved { seed: number; boil: number }

export interface BrushArtResolved {
    data: PathData;
    /** `null` takes the stroke's fill. */
    fill: FillResolved[] | null;
}

interface ArtworkResolved {
    /** `null` where the artwork is the image `src`, or where there is none yet. */
    shape: readonly BrushArtResolved[] | null;
    src: string;
    tint: boolean;
}

export interface GrainResolved { src: string; scale: number; depth: number; anchor: 'paper' | 'tip' }

export interface NibBrushResolved { type: 'nib'; angle: number; ratio: number }
export interface RoughBrushResolved extends SeededResolved { type: 'rough'; amplitude: number; wavelength: number; passes: number }
export interface StretchBrushResolved extends ArtworkResolved { type: 'stretch'; reverse: boolean }
export interface PatternBrushResolved extends ArtworkResolved { type: 'pattern'; gap: number }
export interface ScatterBrushResolved extends ArtworkResolved, SeededResolved {
    type: 'scatter';
    gap: number; size: number; spread: number; sizeJitter: number; angleJitter: number; rotation: number; colorJitter: number;
}
export interface StampBrushResolved extends SeededResolved {
    type: 'stamp';
    tip: string; spacing: number; flow: number; scatter: number; sizeJitter: number; angleJitter: number;
    grain: GrainResolved | null;
    pressure: { size: number; flow: number };
}
export interface BristleBrushResolved extends SeededResolved { type: 'bristle'; count: number; load: number; variation: number }
export interface WashBrushResolved extends SeededResolved { type: 'wash'; edge: number; pooling: number; bleed: number; grain: number }
export interface ShaderBrushResolved extends SeededResolved {
    type: 'shader';
    source: string; contract?: number; shaderId?: string;
    uniforms: ShaderUniformRecord;
    textures: readonly ShaderTexture[];
    reach: number;
}

export type BrushResolved =
    | NibBrushResolved
    | RoughBrushResolved
    | StretchBrushResolved
    | PatternBrushResolved
    | ScatterBrushResolved
    | StampBrushResolved
    | BristleBrushResolved
    | WashBrushResolved
    | ShaderBrushResolved;

/** What a stroke's `brush` accepts. An object with no `type` changes the brush the stroke already has, which is how a tween names one number; `null` takes it off. */
export type Brush = BrushProp | BrushResolved | (Record<string, unknown> & { type?: undefined }) | null;

export const STAMP_TIPS: readonly StampTip[] = ['round', 'soft', 'rough', 'chalk'];
export const STAMP_GRAINS: readonly StampGrain[] = ['paper', 'canvas'];

const num = (value: unknown, fallback: number, min = -Infinity, max = Infinity): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
const unit = (value: unknown, fallback: number): number => num(value, fallback, 0, 1);
const text = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

type Loose = Record<string, any>;

const seeded = (p: Loose): SeededResolved => ({ seed: num(p.seed, 1), boil: num(p.boil, 0, 0) });

function artwork(p: Loose): ArtworkResolved {
    const shape = p.shape as BrushShape | readonly BrushArtResolved[] | null | undefined;
    const pieces: readonly BrushArt[] | null = !shape || shape.length === 0
        ? null
        // A `PathCommand[]` is told from a list of pieces by its entries: a piece has `data`.
        : typeof shape === 'string' || !('data' in (shape[0] as object))
            ? [{ data: shape as PathData }]
            : shape as readonly BrushArt[];
    return {
        shape: pieces && pieces.map((piece) => ({ data: piece.data, fill: piece.fill == null ? null : fillOps.resolve(piece.fill) })),
        src: text(p.src),
        tint: p.tint === true,
    };
}

function grain(value: StampBrushProp['grain']): GrainResolved | null {
    if (value == null) return null;
    const g: GrainProp = typeof value === 'string' ? { src: value } : value;
    return { src: g.src, scale: num(g.scale, 1, 0.01), depth: unit(g.depth, 1), anchor: g.anchor === 'tip' ? 'tip' : 'paper' };
}

const RESOLVE: { readonly [T in BrushType]: (prop: Loose) => Extract<BrushResolved, { type: T }> } = {
    nib: (p) => ({ type: 'nib', angle: num(p.angle, 40), ratio: num(p.ratio, 0.2, 0.01, 1) }),
    rough: (p) => ({
        type: 'rough', amplitude: num(p.amplitude, 3, 0), wavelength: num(p.wavelength, 32, 1),
        passes: Math.round(num(p.passes, 1, 1, 8)), ...seeded(p),
    }),
    stretch: (p) => ({ type: 'stretch', ...artwork(p), reverse: p.reverse === true }),
    pattern: (p) => ({ type: 'pattern', ...artwork(p), gap: num(p.gap, 0, -0.95) }),
    scatter: (p) => ({
        type: 'scatter', ...artwork(p), gap: num(p.gap, 0.5, 0.02), size: num(p.size, 0.5, 0), spread: num(p.spread, 1, 0),
        sizeJitter: unit(p.sizeJitter, 0), angleJitter: num(p.angleJitter, 0, 0), rotation: num(p.rotation, 0),
        colorJitter: unit(p.colorJitter, 0), ...seeded(p),
    }),
    stamp: (p) => ({
        type: 'stamp', tip: text(p.tip, 'round'), spacing: num(p.spacing, 0.1, 0.02), flow: unit(p.flow, 1),
        scatter: num(p.scatter, 0, 0), sizeJitter: unit(p.sizeJitter, 0), angleJitter: num(p.angleJitter, 180, 0),
        grain: grain(p.grain), pressure: { size: unit(p.pressure?.size, 1), flow: unit(p.pressure?.flow, 0) }, ...seeded(p),
    }),
    bristle: (p) => ({ type: 'bristle', count: Math.round(num(p.count, 40, 1, 200)), load: unit(p.load, 0.8), variation: unit(p.variation, 0.3), ...seeded(p) }),
    wash: (p) => ({ type: 'wash', edge: unit(p.edge, 0.5), pooling: unit(p.pooling, 0.4), bleed: num(p.bleed, 0.12, 0, 1), grain: unit(p.grain, 0.3), ...seeded(p) }),
    shader: (p) => ({
        type: 'shader', source: text(p.source),
        ...(p.contract !== undefined ? { contract: p.contract } : {}), ...(p.shaderId !== undefined ? { shaderId: p.shaderId } : {}),
        uniforms: normalizeUniforms(p.uniforms),
        textures: (p.textures ?? []).filter((texture: ShaderTexture) => texture?.name && texture?.src).slice(0, 4),
        reach: num(p.reach, 0, 0, 4), ...seeded(p),
    }),
};

/** Interpolates the numbers of one type of brush, deep; anything else snaps at the midpoint. */
function lerpValue(a: unknown, b: unknown, t: number): unknown {
    if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        if (Array.isArray(a) || Array.isArray(b)) {
            const numeric = Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v) => typeof v === 'number');
            return numeric ? (a as number[]).map((v, i) => lerpValue(v, (b as number[])[i], t)) : t < 0.5 ? a : b;
        }
        return Object.fromEntries(Object.keys(b).map((key) => [key, lerpValue((a as Loose)[key], (b as Loose)[key], t)]));
    }
    return t < 0.5 ? a : b;
}

// A seed names a drawing, so halfway between two is a third unrelated one; counts stay whole.
const SNAPS = new Set(['seed', 'boil', 'count', 'passes', 'contract']);

/** The brush attribute: resolve and tween a stroke's {@link Brush}. */
export const brushOps: AttributeOps<Brush, BrushResolved | null> = {
    resolve: (prop, previous) => {
        if (prop === null || prop === undefined) return null;
        const type = (prop as { type?: BrushType }).type ?? previous?.type;
        const resolve = type && RESOLVE[type];
        if (!resolve) return null;
        // Same brush, so what the prop leaves out stays as it was.
        const base: Loose = previous && previous.type === type ? previous : {};
        return (resolve as (p: Loose) => BrushResolved)({ ...base, ...(prop as Loose) });
    },
    lerp: (from, to, t) => {
        if (from === to) return to;
        if (!from || !to || from.type !== to.type) return t < 0.5 ? from : to;
        const a = from as Loose, b = to as Loose;
        return Object.fromEntries(Object.keys(b).map((key) => [
            key, SNAPS.has(key) ? (t < 0.5 ? a[key] : b[key]) : lerpValue(a[key], b[key], t),
        ])) as unknown as BrushResolved;
    },
};

/** The seed at `time` seconds: stepped on `boil` times a second. */
export function brushSeed(brush: { seed: number; boil: number }, time: number): number {
    return brush.boil > 0 ? brush.seed + Math.floor(Math.max(0, time) * brush.boil + 1e-6) * 101 : brush.seed;
}

/** States the images a brush draws with, as a fill's `declare` does: a built-in tip or grain needs none. */
export function declareBrush(brush: BrushResolved | undefined, assets: AssetScope): void {
    if (!brush) return;
    switch (brush.type) {
        case 'stretch':
        case 'pattern':
        case 'scatter':
            if (brush.src) assets.image(brush.src);
            for (const piece of brush.shape ?? []) if (piece.fill) assets.fill(piece.fill);
            return;
        case 'stamp':
            if (brush.tip && !(STAMP_TIPS as readonly string[]).includes(brush.tip)) assets.image(brush.tip);
            if (brush.grain && !(STAMP_GRAINS as readonly string[]).includes(brush.grain.src)) assets.image(brush.grain.src);
            return;
        case 'shader':
            for (const texture of brush.textures) assets.image(texture.src);
            return;
    }
}

type Options<T extends BrushProp> = Omit<T, 'type'>;

/** Builders for a stroke's `brush`, each returning the plain value a document stores. */
export const Brushes = {
    nib: (options: Options<NibBrushProp> = {}): NibBrushProp => ({ type: 'nib', ...options }),
    rough: (options: Options<RoughBrushProp> = {}): RoughBrushProp => ({ type: 'rough', ...options }),
    stretch: (options: Options<StretchBrushProp>): StretchBrushProp => ({ type: 'stretch', ...options }),
    pattern: (options: Options<PatternBrushProp>): PatternBrushProp => ({ type: 'pattern', ...options }),
    scatter: (options: Options<ScatterBrushProp>): ScatterBrushProp => ({ type: 'scatter', ...options }),
    stamp: (options: Options<StampBrushProp> = {}): StampBrushProp => ({ type: 'stamp', ...options }),
    bristle: (options: Options<BristleBrushProp> = {}): BristleBrushProp => ({ type: 'bristle', ...options }),
    wash: (options: Options<WashBrushProp> = {}): WashBrushProp => ({ type: 'wash', ...options }),
    /** A brush written in WGSL, or a registered `brush` shader pack: `values` resolve to uniforms, and `uniforms` laid over them win. */
    shader: (
        source: ShaderCode | BrushShader,
        options: Omit<Options<ShaderBrushProp>, 'source' | 'shaderId'> & { values?: ShaderPropertyValues } = {},
    ): ShaderBrushProp => {
        const pack = typeof source === 'object' && 'scope' in source ? source : undefined;
        if (pack && pack.scope !== 'brush') {
            throw new Error(
                `Brushes.shader was given a "${(pack as { scope: string }).scope}" shader ("${pack.name}"). ` +
                `A brush is told where it is on a stroke, which a fill or an effect is not; write it with scope "brush".`,
            );
        }
        const { values, uniforms, ...rest } = options;
        return {
            type: 'shader',
            source: pack ? pack.source : typeof source === 'string' ? source : shaderText('Brushes.shader', source),
            ...rest,
            ...(pack ? { uniforms: { ...resolveShaderProperties(pack, values), ...normalizeUniforms(uniforms ?? {}) } } : uniforms === undefined ? {} : { uniforms }),
            ...(pack?.id !== undefined ? { shaderId: pack.id } : {}),
        };
    },
};
