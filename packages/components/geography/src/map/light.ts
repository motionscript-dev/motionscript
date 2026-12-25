/**
 * The light of an hour of the day: where the sun stands, what it and the sky give, and the colour of the air. Level
 * ground at midday takes 1, so a paint looks as it was picked; every other hour is that paint in another light.
 */
export interface Daylight {
    /** Towards the sun, or at night the moon: x east, y up, z south. */
    readonly sun: readonly [number, number, number]
    readonly sunColor: Rgb
    /** What the sky above gives, and what the ground gives back from below. */
    readonly sky: Rgb
    readonly ground: Rgb
    /** The air at the horizon and overhead. */
    readonly haze: Rgb
    readonly zenith: Rgb
    /** The brightness round the sun. */
    readonly glow: Rgb
    /** How much night it is: lit windows, stars. */
    readonly night: number
    /** How much of all this falls on the map; the rest is its paints as picked. */
    readonly lighting: number
}

type Rgb = readonly [number, number, number]

const hex = (v: string, k = 1): Rgb => {
    const at = (i: number) => {
        const c = parseInt(v.slice(i, i + 2), 16) / 255
        return (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * k
    }
    return [at(1), at(3), at(5)]
}

type Key = Omit<Daylight, "sun" | "lighting"> & { readonly hour: number }

const NIGHT: Omit<Key, "hour"> = {
    sunColor: hex("#8fa8e8", 0.10), sky: hex("#5f78b8", 0.22), ground: hex("#3a4468", 0.12),
    haze: hex("#1c2748"), zenith: hex("#070b1c"), glow: hex("#8fa8e8", 0.05), night: 1,
}

const KEYS: readonly Key[] = [
    { hour: 0, ...NIGHT },
    { hour: 4.6, ...NIGHT },
    { hour: 5.6, sunColor: [0, 0, 0], sky: hex("#8b93c9", 0.42), ground: hex("#6a6484", 0.25), haze: hex("#c79aa6"), zenith: hex("#2c3a72"), glow: hex("#ffb08a", 0.5), night: 0.6 },
    { hour: 6.7, sunColor: hex("#ffc08e", 2.3), sky: hex("#b4bce4", 0.72), ground: hex("#a08c94", 0.4), haze: hex("#f3cdb6"), zenith: hex("#6d92cf"), glow: hex("#ffc490", 0.75), night: 0.05 },
    { hour: 9, sunColor: hex("#ffe6c4", 1.6), sky: hex("#c2d6f6", 0.5), ground: hex("#b8b2a8", 0.35), haze: hex("#dbe9f5"), zenith: hex("#4f8fd8"), glow: hex("#fff0d8", 0.3), night: 0 },
    { hour: 13, sunColor: hex("#fff1da", 1.22), sky: hex("#c4d9f8", 0.38), ground: hex("#c4beb4", 0.30), haze: hex("#d6e8f7"), zenith: hex("#3f86d6"), glow: hex("#fff6e4", 0.22), night: 0 },
    { hour: 16.4, sunColor: hex("#ffdfb0", 1.7), sky: hex("#c0d0f2", 0.5), ground: hex("#b8aa9c", 0.36), haze: hex("#e9e4dc"), zenith: hex("#4c88d0"), glow: hex("#ffe3b4", 0.4), night: 0 },
    { hour: 18, sunColor: hex("#ffa869", 2.5), sky: hex("#a9a8dc", 0.62), ground: hex("#94788a", 0.42), haze: hex("#f7bd92"), zenith: hex("#5070b4"), glow: hex("#ffae66", 0.95), night: 0.12 },
    { hour: 18.8, sunColor: hex("#ff7f4e", 0.9), sky: hex("#8d86c4", 0.48), ground: hex("#6d5878", 0.3), haze: hex("#dc9488"), zenith: hex("#34407c"), glow: hex("#ff8f5a", 0.8), night: 0.5 },
    { hour: 20, ...NIGHT, sunColor: [0, 0, 0], sky: hex("#6a78b8", 0.28), haze: hex("#3a3d6c"), zenith: hex("#10173a"), glow: hex("#c07a90", 0.15), night: 0.92 },
    { hour: 21.2, ...NIGHT },
    { hour: 24, ...NIGHT },
]

const SUNRISE = 5.5
const SUNSET = 19
const HIGHEST = 50

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

/** The light at an hour, 0 to 24 and round again, over a latitude: south of the equator the sun crosses the north. */
export function daylight(hour: number, latitude: number, lighting = 1): Daylight {
    const h = ((hour % 24) + 24) % 24
    const i = Math.max(1, KEYS.findIndex((k) => k.hour > h))
    const [a, b] = [KEYS[i - 1], KEYS[i]]
    const t = (h - a.hour) / (b.hour - a.hour)
    const day = h >= SUNRISE && h <= 20
    const dark = 24 - 20 + SUNRISE
    const along = day ? (h - SUNRISE) / (SUNSET - SUNRISE) : ((h - 20 + 24) % 24) / dark
    const up = Math.max(day ? 3 : 14, (day ? HIGHEST : 42) * Math.sin(Math.PI * along))
    const [turn, high] = [(90 + 180 * along) * (Math.PI / 180), up * (Math.PI / 180)]
    const side = Math.max(-1, Math.min(1, latitude / 12))
    const [x, y, z] = [Math.sin(turn) * Math.cos(high), Math.sin(high), -Math.cos(turn) * Math.cos(high) * side]
    const l = Math.hypot(x, y, z)
    const on = Math.max(0, Math.min(1, lighting))
    // Level ground takes exactly 1 of this, so a paint is itself, and a wall a shade less.
    const lit = (from: Rgb, to: Rgb, plain: Rgb): Rgb => mix(plain, mix(from, to, t), on)
    return {
        sun: [x / l, y / l, z / l],
        sunColor: lit(a.sunColor, b.sunColor, [0, 0, 0]),
        sky: lit(a.sky, b.sky, [1, 1, 1]),
        ground: lit(a.ground, b.ground, [0.62, 0.62, 0.66]),
        haze: lit(a.haze, b.haze, [0.80, 0.87, 0.94]),
        zenith: lit(a.zenith, b.zenith, [0.42, 0.62, 0.86]),
        glow: lit(a.glow, b.glow, [0, 0, 0]),
        night: (a.night + (b.night - a.night) * t) * on,
        lighting: on,
    }
}
