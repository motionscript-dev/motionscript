import type { Texture3D } from "./texture";

/** As the real thing: light, shadow, reflections and all a material says of them. */
export interface RealisticLighting3D {
    type: "realistic";
}

/** In flat bands, as a drawing is shaded. */
export interface ToonLighting3D {
    type: "toon";
    /** The bands, a picture from dark on its left to bright on its right. Unset is two. */
    ramp?: Texture3D;
}

/** Its own colour, whatever the light: a screen, an overlay, anything that is a light source itself. */
export interface UnlitLighting3D {
    type: "unlit";
}

/**
 * How surfaces answer light: a scene's (`Canvas3D({ lighting })`), and a material's own in place of it. A value like any
 * other in a document, which {@link Lighting} builds.
 */
export type LightingData3D = RealisticLighting3D | ToonLighting3D | UnlitLighting3D;

/** Builds a {@link LightingData3D}. */
export const Lighting = {
    realistic: (): RealisticLighting3D => ({ type: "realistic" }),
    /** `Lighting.toon({ ramp: BANDS })` */
    toon: (o?: Omit<ToonLighting3D, "type">): ToonLighting3D => ({ type: "toon", ...o }),
    unlit: (): UnlitLighting3D => ({ type: "unlit" }),
} as const;

/** What each kind takes besides its `type`. */
const FIELDS: { readonly [K in LightingData3D["type"]]: readonly string[] } = { realistic: [], toon: ["ramp"], unlit: [] };
export const LIGHTING_TYPES = Object.keys(FIELDS) as readonly LightingData3D["type"][];

export const REALISTIC: RealisticLighting3D = Lighting.realistic();

const isKind = (type: unknown): type is LightingData3D["type"] => typeof type === "string" && Object.hasOwn(FIELDS, type);
const HOW = "write `Lighting.realistic()`, `Lighting.toon({ ramp })` or `Lighting.unlit()`, in a document `{ type: \"toon\" }`";

/** What is wrong with `value` as a lighting, with what to write; `undefined` where nothing is. */
export function lightingIssue3D(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    const type = typeof value === "object" && !Array.isArray(value) ? (value as { type?: unknown }).type : undefined;
    if (!isKind(type)) return `it is a lighting and its settings, not ${JSON.stringify(value)}: ${HOW}.`;
    const unknown = Object.keys(value).filter((key) => key !== "type" && (value as Record<string, unknown>)[key] !== undefined && !FIELDS[type].includes(key));
    if (unknown.length === 0) return undefined;
    return `a ${type} lighting has no ${unknown.map((key) => `\`${key}\``).join(", ")}${FIELDS[type].length ? `, only ${FIELDS[type].map((key) => `\`${key}\``).join(", ")}` : ""}.`;
}

/** `value` if it is a lighting. */
export function lightingOf(value: unknown): LightingData3D | undefined {
    return typeof value === "object" && value !== null && isKind((value as { type?: unknown }).type) ? value as LightingData3D : undefined;
}
