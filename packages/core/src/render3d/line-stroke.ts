import type { StrokeCap, StrokeJoin } from "@/attributes/shape/stroke/stroke";
import { resolveFill3D, type Fill3D } from "./fill3d";
import { Lighting } from "./lighting";
import type { Material3D } from "./material";

/** What a 3D line's `weight` is counted in: pixels of the picture, the same however far off it is, or metres of the scene. */
export type WeightUnit3D = "px" | "m";

/** A 3D line's paint, in the words of the 2D `Stroke`. */
export interface LineStroke3D {
    /** What the line is painted with: a colour, or any fill, laid over the whole of it. White when left out. */
    fill?: Fill3D;
    /** How thick it is, in {@link weightUnit}. Default 1. */
    weight?: number;
    /** Default `'px'`: as thick near and far, facing whoever looks. In `'m'` it is a round bar in the scene, which gets smaller with distance, down to a pixel, and casts shadows. */
    weightUnit?: WeightUnit3D;
    /** Dash and gap lengths, in metres whatever the unit of the weight. A single number `n` becomes `[n, n]`. */
    dash?: number | readonly (number | undefined)[];
    dashOffset?: number;
    /** How the ends of each dash and of an open line are shaped (default `'butt'`); `startCap`/`endCap` override it at the line's two ends. */
    cap?: StrokeCap;
    startCap?: StrokeCap;
    endCap?: StrokeCap;
    /** How two segments meet at a corner (default `'miter'`). */
    join?: StrokeJoin;
    /** Maximum miter length to stroke width ratio before a `'miter'` join truncates to a bevel (default 4). */
    miterLimit?: number;
}

/** The shape of a line as it is recorded: its {@link LineStroke3D} without the paint, whole. */
export interface LineShape3D {
    readonly weight: number;
    readonly weightUnit: WeightUnit3D;
    readonly dash: readonly number[];
    readonly dashOffset: number;
    readonly cap: StrokeCap;
    readonly startCap: StrokeCap;
    readonly endCap: StrokeCap;
    readonly join: StrokeJoin;
    readonly miterLimit: number;
}

const CAPS: readonly unknown[] = ["butt", "round", "square"] satisfies StrokeCap[];
const JOINS: readonly unknown[] = ["miter", "round", "bevel"] satisfies StrokeJoin[];

/** What a 2D stroke has and a line in space can't. */
const FLAT_ONLY: Readonly<Record<string, string>> = {
    align: "a line in space has no inside: it is centred on its points.",
    profile: "it is as thick all along. Draw a tube with a `radius` for each point instead.",
    brush: "a brush is drawn flat. Draw it in 2D on a plane (`Tex.surface`) instead.",
    capScale: "it has no markers.",
};
const WORDS: ReadonlySet<string> = new Set<keyof LineStroke3D>(["fill", "weight", "weightUnit", "dash", "dashOffset", "cap", "startCap", "endCap", "join", "miterLimit"]);

const DEFAULTS: LineShape3D = { weight: 1, weightUnit: "px", dash: [], dashOffset: 0, cap: "butt", startCap: "butt", endCap: "butt", join: "miter", miterLimit: 4 };

const lengths = (dash: LineStroke3D["dash"]): readonly number[] => {
    const list = (Array.isArray(dash) ? dash : [dash]).filter((d): d is number => typeof d === "number" && Number.isFinite(d));
    return list.length === 1 ? [list[0], list[0]] : list;
};

/** The shape `stroke` gives a line of `material`, whose own width and dashes count where the stroke says none, and what of it can't be. */
export function lineShape3D(stroke: LineStroke3D | undefined, material: Material3D | undefined): { shape: LineShape3D; strays?: Readonly<Record<string, string>> } {
    const own = material?.type === "lineBasic" || material?.type === "lineDashed" ? material : undefined;
    const dashed = own?.type === "lineDashed" ? own : undefined;
    if (!stroke && !own) return { shape: DEFAULTS };
    const strays: Record<string, string> = {};
    const given = (stroke ?? {}) as LineStroke3D & Record<string, unknown>;
    const wrong = (key: string, why: string) => (strays[`stroke.${key}`] = `A 3D line has no \`stroke.${key}\`: ${why}`);
    for (const key in given) {
        if (WORDS.has(key) || given[key] === undefined || given[key] === null) continue;
        wrong(key, FLAT_ONLY[key] ?? `it has ${[...WORDS].map((w) => `\`${w}\``).join(", ")}.`);
    }
    const one = <T>(key: string, value: unknown, of: readonly unknown[], fallback: T): T => {
        if (value === undefined || value === null) return fallback;
        if (of.includes(value)) return value as T;
        strays[`stroke.${key}`] = `\`stroke.${key}\` is ${JSON.stringify(value)}, and a 3D line's is ${of.map((v) => JSON.stringify(v)).join(", ")}.`;
        return fallback;
    };
    const number = (value: number | undefined, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
    const cap = one<StrokeCap>("cap", given.cap, CAPS, "butt");
    const scale = number(dashed?.scale, 1) || 1;
    const shape: LineShape3D = {
        weight: Math.max(0, number(given.weight, number(own?.width, 1))),
        weightUnit: one<WeightUnit3D>("weightUnit", given.weightUnit, ["px", "m"], "px"),
        dash: given.dash !== undefined ? lengths(given.dash) : dashed ? [number(dashed.dashSize, 3) / scale, number(dashed.gapSize, 1) / scale] : [],
        dashOffset: number(given.dashOffset, 0),
        cap,
        startCap: one("startCap", given.startCap, CAPS, cap),
        endCap: one("endCap", given.endCap, CAPS, cap),
        join: one("join", given.join, JOINS, "miter"),
        miterLimit: number(given.miterLimit, 4),
    };
    return Object.keys(strays).length > 0 ? { shape, strays } : { shape };
}

/** What a line painted with `fill` is made of: a colour is that colour, and anything richer lies over the whole line, unlit. */
export function lineMaterial3D(fill: Fill3D | undefined, opacity: number | undefined): Material3D {
    const { color, map } = resolveFill3D(fill);
    const faded = opacity !== undefined && { opacity };
    if (map === undefined) return { type: "lineBasic", ...(color !== undefined && { color }), ...faded };
    return { type: "lit", lighting: Lighting.unlit(), fill, fillSpan: "object", ...faded };
}
