import { Tex, type FillResolved } from "@motionscript/sdk"

/** An sRGB colour and its alpha, as a shader's `vec4f`. */
export type Rgba = [r: number, g: number, b: number, a: number]

const NONE: Rgba = [0, 0, 0, 0]

function over(under: Rgba, [r, g, b, a]: Rgba): Rgba {
    const alpha = a + under[3] * (1 - a)
    if (alpha <= 0) return NONE
    const mix = (top: number, bottom: number) => (top * a + bottom * under[3] * (1 - a)) / alpha
    return [mix(r, under[0]), mix(g, under[1]), mix(b, under[2]), alpha]
}

/** The one colour a fill of solid layers comes to; clear for an empty one. */
export function solidOf(fill: readonly FillResolved[]): Rgba {
    return fill.reduce<Rgba>((under, layer) => {
        if (layer.type !== "solid") return under
        const [r, g, b, a = 1] = layer.color
        return over(under, [r, g, b, a * (layer.opacity ?? 1)])
    }, NONE)
}

/** The colour a fill has at `t` along it: a solid's own, a linear gradient's from its first stop to its last. */
function colorAt(fill: readonly FillResolved[], t: number): Rgba {
    return fill.reduce<Rgba>((under, layer) => {
        if (layer.type === "solid") {
            const [r, g, b, a = 1] = layer.color
            return over(under, [r, g, b, a * (layer.opacity ?? 1)])
        }
        if (layer.type !== "linear-gradient" || layer.colors.length === 0) return under
        const { colors, stops } = layer
        let i = 0
        while (i + 1 < colors.length && (stops[i + 1] ?? 1) <= t) i++
        const from = colors[i]
        const to = colors[Math.min(i + 1, colors.length - 1)]
        const span = (stops[i + 1] ?? 1) - (stops[i] ?? 0)
        const k = span > 0 ? Math.max(0, Math.min(1, (t - (stops[i] ?? 0)) / span)) : 0
        const mix = (c: number) => (from[c] ?? 1) + ((to[c] ?? 1) - (from[c] ?? 1)) * k
        return over(under, [mix(0), mix(1), mix(2), mix(3) * (layer.opacity ?? 1)])
    }, NONE)
}

const RAMP = 64
const KEPT_RAMPS = 32
const ramps = new Map<string, ReturnType<typeof Tex.data>>()

/** A fill as the texture a height is looked up in: a gradient runs from the lowest roof to the tallest. */
export function rampOf(fill: readonly FillResolved[]): ReturnType<typeof Tex.data> {
    const key = JSON.stringify(fill)
    let ramp = ramps.get(key)
    if (!ramp) {
        const pixels = new Uint8Array(RAMP * 4)
        for (let i = 0; i < RAMP; i++) colorAt(fill, i / (RAMP - 1)).forEach((c, k) => (pixels[i * 4 + k] = Math.round(Math.max(0, Math.min(1, c)) * 255)))
        ramp = Tex.data(pixels, RAMP, 1, { colorSpace: "linear" })
        if (ramps.size >= KEPT_RAMPS) for (const oldest of ramps.keys()) { ramps.delete(oldest); break }
        ramps.set(key, ramp)
    }
    return ramp
}
