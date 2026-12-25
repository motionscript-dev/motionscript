import { Fills, Graphics2D } from "@motionscript/sdk"
import { arrived } from "@motionscript/sdk/component"

import type { NameKind, RoadKind } from "./features"
import { tileKey } from "./mercator"
import { project, smooth, zoomAt, type CoverTile, type MapCamera } from "./camera"
import { BUILDING_ZOOM, ROOFS, STREET_STEPS, pointAlong, type PlacedName, type PlacedStreet } from "./bake"
import { blocks, names } from "./cache"

/** How each kind of name reads: the zooms it comes and goes between, its size, and who gives way to whom. */
interface Manner {
    readonly from: number
    readonly to: number
    readonly size: number
    readonly rank: number
    readonly spaced?: number
    readonly capitals?: boolean
    readonly weight: number
}

const MANNERS: Readonly<Record<NameKind, Manner>> = {
    country: { from: 1.6, to: 6.4, size: 25, rank: 6, spaced: 2.5, capitals: true, weight: 600 },
    city: { from: 2.8, to: 13.6, size: 21, rank: 5, weight: 600 },
    state: { from: 4.3, to: 8, size: 18, rank: 4, spaced: 2.5, capitals: true, weight: 500 },
    district: { from: 12.4, to: 16.4, size: 19, rank: 3, spaced: 1.6, capitals: true, weight: 600 },
    sight: { from: 15.7, to: 23, size: 16, rank: 2, weight: 600 },
    sea: { from: 1.2, to: 7.5, size: 21, rank: 4.5, spaced: 2.5, weight: 500 },
    water: { from: 10, to: 17, size: 17, rank: 1, spaced: 1, weight: 500 },
}

/** Zooms after the data's own first one that a name comes in: its tiles are drawn half the size of these. */
const LATER = 0.7

/** The roads whose names come first. */
const MAIN: ReadonlySet<RoadKind> = new Set(["motorway", "trunk", "primary", "secondary"])

export interface NameStyle {
    /** sRGB, with its alpha. */
    readonly ink: readonly number[]
    readonly halo: readonly number[]
    readonly water: readonly number[]
    readonly language: string
    readonly fontFamily: string
}

interface Wanted {
    readonly text: string
    readonly x: number
    readonly y: number
    readonly wide: number
    readonly high: number
    readonly size: number
    readonly rank: number
    readonly manner: Pick<Manner, "spaced" | "weight">
    readonly wet: boolean
    readonly path?: string
    opacity: number
}

/** About how wide a line sets, in px: enough to keep names apart. */
function widthOf(text: string, size: number, spaced = 0): number {
    let em = 0
    for (const ch of text) em += ch > "⺀" ? 1 : /[A-Z0-9MW]/.test(ch) ? 0.67 : /[iljtfr .,'I]/.test(ch) ? 0.31 : 0.55
    return em * size + text.length * spaced
}

function inLanguage(all: Readonly<Record<string, string>>, language: string): string {
    return all[language] ?? all[""] ?? all.en ?? ""
}

/** The highest roof between a point and the lens against how high the line of sight is there: 1 is clear, 0 is hidden. */
function clear(c: MapCamera, x: number, y: number): number {
    const n = 2 ** BUILDING_ZOOM
    const metres = c.world / c.meter
    const [dx, dy, dz] = [c.eye[0] - (x - c.x) * c.world, c.eye[1], c.eye[2] - (y - c.y) * c.world]
    const flat = Math.hypot(dx, dz) || 1
    let out = 1
    let at = [NaN, NaN]
    let roofs: Uint8Array | undefined
    for (let step = 10; step <= 420; step += step < 80 ? 10 : 24) {
        const px = x + ((dx / flat) * step) / metres
        const py = y + ((dz / flat) * step) / metres
        const sight = (dy / flat) * step
        if (sight > 260) break
        const [tx, ty] = [Math.floor(px * n), Math.floor(py * n)]
        if (tx !== at[0] || ty !== at[1]) {
            at = [tx, ty]
            roofs = blocks.peek(tileKey(BUILDING_ZOOM, tx, ty))?.roofs
        }
        const roof = roofs ? roofs[Math.floor((py * n - ty) * ROOFS) * ROOFS + Math.floor((px * n - tx) * ROOFS)] * 4 : 0
        out = Math.min(out, smooth(-7, 5, sight - roof + (roof === 0 ? 20 : 0)))
        if (out === 0) return 0
    }
    return out
}

function hazeAt(c: MapCamera, away: number): number {
    return 1 - smooth(0.3, 0.72, away / c.reach) * (1 - smooth(4, 5.6, 9.6 - c.zoom))
}

/** The names a view shows, most important first, each as solid as the ones over it leave room for. */
function wantedNames(c: MapCamera, cover: readonly CoverTile[], style: NameStyle, heightAt: (x: number, y: number) => number, rise: number): Wanted[] {
    const places = new Map<string, { place: PlacedName; share: number }>()
    const streets = new Map<PlacedStreet, { at: CoverTile; share: number }>()
    const collect = (t: CoverTile, whole: number) => {
        const key = tileKey(t.z, t.x, t.y)
        const found = names.peek(key)
        if (!found) return
        const share = whole * arrived(`geo:names:${key}`)
        const turns = Math.floor(t.x / 2 ** t.z)
        for (const place of found.places) {
            const id = turns === 0 ? place.id : `${place.id}:${turns}`
            const kept = places.get(id)
            if (kept) kept.share = Math.min(1, kept.share + share)
            else places.set(id, { place, share })
        }
        for (const street of found.streets) if (!streets.has(street)) streets.set(street, { at: t, share })
    }
    const seen = new Set<string>()
    for (const t of cover) {
        collect(t, t.fade)
        if (t.fade >= 1) continue
        const above = { z: t.z - 1, x: Math.floor(t.x / 2), y: Math.floor(t.y / 2), fade: 1 }
        const key = tileKey(above.z, above.x, above.y)
        if (seen.has(key)) continue
        seen.add(key)
        collect(above, 1 - t.fade)
    }

    const k = Math.max(0.5, Math.min(2, Math.min(c.height, c.width) / 1080)) * 1.15
    const out: Wanted[] = []
    for (const { place, share } of places.values()) {
        const manner = MANNERS[place.kind]
        const plain = inLanguage(place.names, style.language)
        const text = manner.capitals ? plain.toLocaleUpperCase() : plain
        const ground = heightAt(place.x, place.y)
        let up = 0
        if (place.kind === "sight" && rise > 0) up = roofAt(place.x, place.y) * rise + 6
        const at = project(c, place.x, place.y, ground * c.climb + up * c.meter)
        if (!at.seen || Math.abs(at.x) > c.width * 0.6 || Math.abs(at.y) > c.height * 0.6) continue
        const sharp = zoomAt(c, at.away)
        const from = Math.max(manner.from, place.from + LATER)
        const opacity = share * smooth(from, from + 0.6, sharp) * (1 - smooth(manner.to - 0.7, manner.to, sharp)) * hazeAt(c, at.away)
        if (opacity < 0.02) continue
        const size = manner.size * k * (place.kind === "city" || place.kind === "country" ? 0.75 + 0.6 * place.weight : 1)
        const wet = place.kind === "sea" || place.kind === "water"
        out.push({ text, x: at.x, y: at.y, wide: widthOf(text, size, (manner.spaced ?? 0) * k), high: size * 1.25, size, rank: manner.rank + place.weight, manner: { spaced: (manner.spaced ?? 0) * k, weight: manner.weight }, wet, opacity })
    }
    for (const [street, { at, share }] of streets) {
        const wanted = alongStreet(c, street, at, share, heightAt, rise, k)
        if (wanted) out.push(wanted)
    }
    return out.sort((a, b) => b.rank - a.rank || (a.text < b.text ? -1 : 1))
}

function roofAt(x: number, y: number): number {
    const n = 2 ** BUILDING_ZOOM
    const [tx, ty] = [Math.floor(x * n), Math.floor(y * n)]
    const roofs = blocks.peek(tileKey(BUILDING_ZOOM, tx, ty))?.roofs
    return roofs ? roofs[Math.floor((y * n - ty) * ROOFS) * ROOFS + Math.floor((x * n - tx) * ROOFS)] * 4 : 0
}

function alongStreet(c: MapCamera, { name, kind, length, world }: PlacedStreet, t: CoverTile, share: number, heightAt: (x: number, y: number) => number, rise: number, k: number): Wanted | null {
    const n = 2 ** t.z
    const along = (step: number): [number, number] => [world[step * 2], world[step * 2 + 1]]
    const middle = along(STREET_STEPS / 2)
    const ground = heightAt(...middle) * c.climb
    const at = project(c, middle[0], middle[1], ground)
    if (!at.seen || Math.abs(at.x) > c.width * 0.55 || Math.abs(at.y) > c.height * 0.55) return null
    const wide = MAIN.has(kind)
    const from = wide ? 14.6 : 15.5
    const sharp = zoomAt(c, at.away)
    let opacity = share * smooth(from, from + 0.6, sharp) * hazeAt(c, at.away)
    if (opacity < 0.02) return null
    const size = (wide ? 15.5 : 13.5) * k * Math.max(0.75, Math.min(1.25, (c.distance / at.away) ** 0.5))
    const run = widthOf(name, size) * 1.08
    // Too short for its name however it lies: twice its length allows for the end nearest the lens.
    if (((length / n) * c.world * c.distance * 2) / at.away < run) return null
    // The stretch of it in the picture, by equal steps along the ground.
    const points: [number, number][] = []
    for (let i = 0; i <= STREET_STEPS; i++) {
        const p = along(i)
        const q = project(c, p[0], p[1], ground)
        if (q.seen) points.push([q.x, -q.y])
    }
    if (points.length < 5) return null
    const lengths = [0]
    for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]))
    const whole = lengths[lengths.length - 1]
    opacity *= smooth(1.02, 1.35, whole / run)
    if (opacity < 0.02) return null
    const flat = points.flat()
    const pick = (d: number): [number, number] => pointAlong(flat, d)
    const [a, b] = [(whole - run) / 2, (whole + run) / 2]
    const stretch: [number, number][] = []
    for (let i = 0; i <= 8; i++) stretch.push(pick(a + ((b - a) * i) / 8))
    // One that turns a corner would bunch its letters.
    const straight = Math.hypot(stretch[8][0] - stretch[0][0], stretch[8][1] - stretch[0][1]) / run
    opacity *= smooth(0.9, 0.97, straight)
    if (rise > 0 && opacity > 0.02 && c.sinTilt > 0.05) {
        let open = 0
        for (const step of [6, 8, 10]) open += clear(c, ...along(step)) / 3
        opacity *= 1 - (1 - smooth(0.3, 0.9, open)) * rise
    }
    if (opacity < 0.02) return null
    if (stretch[8][0] < stretch[0][0]) stretch.reverse()
    // Set on its centre line, not standing on it.
    const angle = Math.atan2(stretch[8][1] - stretch[0][1], stretch[8][0] - stretch[0][0])
    const [ox, oy] = [-Math.sin(angle) * size * 0.34, Math.cos(angle) * size * 0.34]
    const path = stretch.map(([x, y], i) => `${i === 0 ? "M" : "L"}${(x + ox).toFixed(2)} ${(y + oy).toFixed(2)}`).join("")
    const xs = stretch.map(([x]) => x)
    const ys = stretch.map(([, y]) => -y)
    const [left, right, low, high] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    return {
        text: name, x: (left + right) / 2, y: (low + high) / 2, wide: right - left + size * 0.5, high: high - low + size, size,
        rank: wide ? 1.7 : 0.5, manner: { weight: 500 }, wet: false, path, opacity,
    }
}

/** Fades each name by how far the ones before it reach into its room, so none ever pops. */
function makeRoom(list: Wanted[]): void {
    const kept: Wanted[] = []
    for (const one of list) {
        for (const other of kept) {
            const gap = one.size * 0.9
            const over = (d: number, room: number) => 1 - smooth(0, gap * 1.6, Math.abs(d) - room - gap * 0.3)
            const hit = over(one.x - other.x, (one.wide + other.wide) / 2) * over(one.y - other.y, (one.high + other.high) / 2)
            one.opacity *= 1 - Math.min(1, hit * other.opacity * 1.6)
            if (one.opacity < 0.02) break
        }
        // Half a name is a smudge: past half it is nearly whole, below it nearly gone.
        one.opacity = smooth(0.25, 0.8, one.opacity)
        if (one.opacity >= 0.02) kept.push(one)
    }
    list.length = 0
    list.push(...kept)
}

const MOST_NAMES = 140

/** The names of what the picture shows, over it. */
export function drawNames(c: MapCamera, cover: readonly CoverTile[], style: NameStyle, heightAt: (x: number, y: number) => number, rise: number): Graphics2D[] {
    const list = wantedNames(c, cover, style, heightAt, rise)
    makeRoom(list)
    // The least important first, so the greatest lies on top.
    return list.slice(0, MOST_NAMES).reverse().map(({ text, x, y, wide, size, manner, wet, path, opacity }) => {
        const paint = (color: readonly number[], k = 1) => Fills.color([color[0], color[1], color[2], (color[3] ?? 1) * opacity * k] as never)
        return new Graphics2D()
            .text({
                text,
                variant: "label",
                fontSize: size,
                fontWeight: manner.weight,
                letterSpacing: manner.spaced ?? 0,
                ...(style.fontFamily === "" ? {} : { fontFamily: style.fontFamily }),
                wrap: false,
                width: wide,
                textAlign: "center",
                ...(path ? { path, x: 0, y: 0 } : { x, y }),
            } as never)
            .stroke([{ weight: size * 0.15, fill: paint(style.halo), align: "outside", join: "round" }] as never)
            .fill(paint(wet ? style.water : style.ink))
    })
}
