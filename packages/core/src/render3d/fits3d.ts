import { isColorString } from "@/attributes/shape/fill/color/parser";

/** What a value of a 3D scene has to be, and how to say so. */
export interface Fit3D {
    readonly takes: (value: unknown) => boolean;
    /** Reads on from "… is": "a number above 0". */
    readonly says: string;
}

export type Fits3D = Readonly<Record<string, Fit3D>>;

/** A value as an issue shows it; `JSON` alone writes NaN as null. */
export function shown3D(value: unknown): string {
    return typeof value === "number" ? String(value) : JSON.stringify(value) ?? String(value);
}

/** A finite number within `limits`; `what` says what it is of and in. */
export function numberFit(limits: { above?: number; least?: number; below?: number; most?: number } = {}, what?: string): Fit3D {
    const { above, least, below, most } = limits;
    const range = least !== undefined && most !== undefined ? `, ${least} to ${most}`
        : [above !== undefined && ` above ${above}`, least !== undefined && `, ${least} or more`, below !== undefined && ` and below ${below}`, most !== undefined && ` and at most ${most}`].filter(Boolean).join("");
    return {
        takes: (v) => typeof v === "number" && Number.isFinite(v) && (above === undefined || v > above) && (least === undefined || v >= least) && (below === undefined || v < below) && (most === undefined || v <= most),
        says: `${what ? `${what}: ` : ""}a number${range}`,
    };
}

export function namedFit(names: readonly string[]): Fit3D {
    return { takes: (v) => typeof v === "string" && names.includes(v), says: `one of ${names.map((name) => `"${name}"`).join(", ")}` };
}

export const FLAG: Fit3D = { takes: (v) => typeof v === "boolean", says: "true or false" };

export const TEXT: Fit3D = { takes: (v) => typeof v === "string", says: "a text" };

export const COLOR: Fit3D = {
    takes: (v) => (typeof v === "string" ? isColorString(v) : Array.isArray(v) && v.length === 4 && v.every(Number.isFinite)),
    says: 'a colour: a CSS string such as "#ffd9a0", or [r, g, b, a] of 0 to 1',
};

export const NODES: Fit3D = { takes: (v) => Array.isArray(v) && v.every(TEXT.takes), says: 'a list of nodes by their `key` or `id`, `["hero"]`' };

export const POINT: Fit3D = {
    takes: (v) => Number.isFinite(v) || (Array.isArray(v) ? v.length === 3 && v.every(Number.isFinite)
        : typeof v === "object" && v !== null && ["x", "y", "z"].every((axis) => Number.isFinite((v as Record<string, unknown>)[axis]))),
    says: "a point, [x, y, z] in metres",
};

/** Whether a formula makes `value`, or a part of it. */
export function isComputed3D(value: unknown, computed: (value: unknown) => boolean): boolean {
    return computed(value) || (typeof value === "object" && value !== null && Object.values(value).some(computed));
}

const isUnset = (value: unknown) => value === undefined || value === null;

/** What was expected of `value`, or `undefined` where it is that, or unset. */
export function misfit3D(fit: Fit3D | undefined, value: unknown): string | undefined {
    return !fit || isUnset(value) || fit.takes(value) ? undefined : fit.says;
}

/** `item` without the values that are not what `fits` says, nor the unset ones, so that the defaults stand: `item` itself where all are. */
export function fitting3D<T extends object>(fits: Fits3D, item: T): T {
    const wrong = Object.entries(item).filter(([key, value]) => Object.hasOwn(fits, key) && (isUnset(value) || misfit3D(fits[key], value) !== undefined));
    if (wrong.length === 0) return item;
    const out = { ...item };
    for (const [key] of wrong) delete (out as Record<string, unknown>)[key];
    return out;
}
