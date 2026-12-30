export const TONE_TYPES = ["neutral", "agx", "aces", "reinhard", "cineon", "linear"] as const;
export type ToneType3D = (typeof TONE_TYPES)[number];

/** How light brighter than a screen is brought onto one. A value like any other in a document, which {@link Tone} builds. */
export interface ToneData3D {
    type: ToneType3D;
}

/** Builds a {@link ToneData3D}. No tone mapping at all, light as it is, is `null`. */
export const Tone = {
    /** Keeps colours as they are written, and lets only what is near white and over it fade to white: what a scene has that says none. */
    neutral: (): ToneData3D => ({ type: "neutral" }),
    /** Softer and paler all through, as film is. */
    agx: (): ToneData3D => ({ type: "agx" }),
    /** More contrast and stronger colours. */
    aces: (): ToneData3D => ({ type: "aces" }),
    reinhard: (): ToneData3D => ({ type: "reinhard" }),
    cineon: (): ToneData3D => ({ type: "cineon" }),
    /** Exposure only: what is brighter than the screen is cut off. */
    linear: (): ToneData3D => ({ type: "linear" }),
} as const;

/** `value` if it is a tone mapping, `null` as it is. */
export function toneOf(value: unknown): ToneData3D | null | undefined {
    if (value === null) return null;
    return typeof value === "object" && (TONE_TYPES as readonly unknown[]).includes((value as { type?: unknown }).type) ? value as ToneData3D : undefined;
}

/** What is wrong with `value` as a tone mapping, with what to write; `undefined` where nothing is. */
export function toneIssue3D(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (toneOf(value) === undefined) {
        return `it is a tone mapping, not ${JSON.stringify(value)}: write \`Tone.agx()\`, in a document \`{ type: "agx" }\`, of ${TONE_TYPES.join(", ")}, or null for light as it is.`;
    }
    const unknown = Object.keys(value ?? {}).filter((key) => key !== "type");
    return unknown.length === 0 ? undefined : `a tone mapping has no ${unknown.map((key) => `\`${key}\``).join(", ")}: how bright it all is is the stage's \`exposure\`.`;
}
