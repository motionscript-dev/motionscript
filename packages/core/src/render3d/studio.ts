import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import { colorOps } from "@/attributes/shape/fill/lerp";
import { resolveVector3, type Vector3Input } from "./vector3";

/**
 * A rectangle of light in the photo studio. It faces the subject, which stands at the origin; +Z is the front. Only
 * how large it looks from there counts, so twice as far and twice as large is the same panel.
 */
export interface StudioPanel3D {
    /** The panel's centre. */
    position: Vector3Input;
    width: number;
    height: number;
    /** Default white. */
    color?: Color;
    /** How bright it is, where 1 is the white of a page: a real light is many times that. 0 is a black flag, which draws a dark edge on glass and metal. Default 10. */
    intensity?: number;
    /** How much of the panel fades out toward its edge, 0–1. Default 0.2. */
    softness?: number;
}

/** What a studio is painted from. A later panel hides those behind it. */
export interface StudioData3D {
    panels: readonly StudioPanel3D[];
    /** The light the floor sends up. It sweeps into {@link backdrop} at the horizon. */
    floor: Color;
    /** The light from everywhere else. */
    backdrop: Color;
}

/** The studios to start from, in the order a host offers them. */
export const STUDIO_LAYOUT_NAMES = ["product", "portrait", "rim", "bright"] as const;
export type StudioLayout3D = (typeof STUDIO_LAYOUT_NAMES)[number];

/** A {@link StudioLayout3D} (`"product"` when unset), and what is changed about it; `panels` replaces all of its own. */
export interface StudioOptions3D extends Partial<StudioData3D> {
    layout?: StudioLayout3D;
}

export const STUDIO_PANEL_DEFAULTS = { color: "#ffffff", intensity: 10, softness: 0.2 } as const;

/** `panel` with its defaults, also where a field is there but `undefined`. */
export function studioPanel3D({ position, width, height, color, intensity, softness }: StudioPanel3D): Required<StudioPanel3D> {
    return {
        position, width, height,
        color: color ?? STUDIO_PANEL_DEFAULTS.color,
        intensity: intensity ?? STUDIO_PANEL_DEFAULTS.intensity,
        softness: softness ?? STUDIO_PANEL_DEFAULTS.softness,
    };
}

/** Chosen by eye on metal, glass, plastic, skin tones and clay. */
export const STUDIO_LAYOUTS: Readonly<Record<StudioLayout3D, StudioData3D>> = {
    // The upright panels reach below the horizon: that is what upright surfaces mirror to a camera above them.
    // A soft key, a tall strip opposite, a broad light over the key's shoulder, which throws the shadow, and a cool edge behind.
    product: {
        floor: "#5c5955",
        backdrop: "#3c3e42",
        panels: [
            { position: [-3.4, 1.0, 2.6], width: 2.6, height: 5, color: "#fff6ec", intensity: 6, softness: 0.35 },
            { position: [4, 0.8, 1.2], width: 1.1, height: 6, intensity: 8, softness: 0.25 },
            { position: [-2.1, 4.5, 1.3], width: 5, height: 3, intensity: 5.5, softness: 0.4 },
            { position: [-3.6, 1.2, -2.6], width: 0.7, height: 5, color: "#e8f1ff", intensity: 7, softness: 0.3 },
        ],
    },
    // One big warm key close by, a dim cool fill, and a light on the hair.
    portrait: {
        floor: "#4a423c",
        backdrop: "#2c2b2a",
        panels: [
            { position: [-2.8, 1.6, 2.6], width: 3.2, height: 4.6, color: "#ffeedd", intensity: 6.5, softness: 0.6 },
            { position: [4, 0.6, 2], width: 2.6, height: 4, color: "#dde8ff", intensity: 1.6, softness: 0.8 },
            { position: [3, 3.2, -2.8], width: 1, height: 3.6, color: "#fff4e6", intensity: 9, softness: 0.3 },
        ],
    },
    // Dark, with tall strips behind that draw only the outline.
    rim: {
        floor: "#0b0b0d",
        backdrop: "#08090b",
        panels: [
            { position: [-3.8, 0.8, -1.8], width: 1, height: 6, color: "#eaf2ff", intensity: 22, softness: 0.3 },
            { position: [3.8, 0.8, -1.8], width: 1, height: 6, color: "#fff1e2", intensity: 22, softness: 0.3 },
            { position: [0, 5, -2.4], width: 4, height: 0.7, intensity: 12, softness: 0.3 },
        ],
    },
    // Light all round, with black flags at the sides so that glass and metal keep an edge.
    bright: {
        floor: "#d0d0d0",
        backdrop: "#b4b7bb",
        panels: [
            { position: [0, 5, 0.6], width: 7, height: 5, intensity: 4, softness: 0.5 },
            { position: [-4, 0.8, 2.4], width: 3, height: 5, intensity: 4.5, softness: 0.5 },
            { position: [4, 0.8, 2.4], width: 1.4, height: 5, intensity: 4.5, softness: 0.4 },
            { position: [4.6, 0.8, -0.8], width: 1.6, height: 6, intensity: 0.02, softness: 0.4 },
            { position: [-4.6, 0.8, -1.2], width: 1.6, height: 6, intensity: 0.02, softness: 0.4 },
        ],
    },
};

/** The studio `options` describe. */
export function studioData3D({ layout, panels, floor, backdrop }: StudioOptions3D = {}): StudioData3D {
    const base = STUDIO_LAYOUTS[layout ?? "product"] ?? STUDIO_LAYOUTS.product;
    return { panels: panels ?? base.panels, floor: floor ?? base.floor, backdrop: backdrop ?? base.backdrop };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function mixColor(from: Color, to: Color, t: number): NormalizedColor {
    return colorOps.lerp(colorOps.resolve(from), colorOps.resolve(to), t);
}

/** Each panel on its way to the one in its place. `null` for two studios without the same number of them. */
export function lerpStudio3D(from: StudioData3D, to: StudioData3D, t: number): StudioData3D | null {
    if (from.panels.length !== to.panels.length) return null;
    const panels = to.panels.map((end, i): StudioPanel3D => {
        const a = studioPanel3D(from.panels[i]!), b = studioPanel3D(end);
        const p = resolveVector3(a.position), q = resolveVector3(b.position);
        return {
            position: { x: mix(p.x, q.x, t), y: mix(p.y, q.y, t), z: mix(p.z, q.z, t) },
            width: mix(a.width, b.width, t),
            height: mix(a.height, b.height, t),
            color: mixColor(a.color, b.color, t),
            intensity: mix(a.intensity, b.intensity, t),
            softness: mix(a.softness, b.softness, t),
        };
    });
    return { panels, floor: mixColor(from.floor, to.floor, t), backdrop: mixColor(from.backdrop, to.backdrop, t) };
}
