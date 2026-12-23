import type { MapFeatures, RoadKind } from "./features"

/**
 * A tile's ground as distance fields: each texel says how far it is from the nearest edge of the water, the parks, the
 * roads and the highways. A shader draws any of them in any colour from it, with an edge that stays sharp however close
 * the camera comes, over flat ground or mountains.
 */

/** Texels across the picture of a tile: a power of two, so its smaller copies halve evenly. */
export const TILE_SIDE = 512
/** Of those, how many lie beyond each edge, so a tile seen from afar filters into its neighbour without a seam. */
export const TILE_BORDER = 8
/** Texels across the tile itself. */
export const TILE_TEXELS = TILE_SIDE - 2 * TILE_BORDER
/** How many texels from an edge the field reaches: 255 is this far inside, 0 this far outside. */
export const FIELD_REACH = 4

export interface GroundRaster {
    /** `TILE_SIDE` squared RGBA: water, parks, roads, highways. */
    readonly paint: Uint8Array
    /** The same of the borders between countries and states (red), or `null` where there are none. */
    readonly borders: Uint8Array | null
}

/** The square of a data tile one picture shows: the whole of it (`size` 1), or a part, for a zoom deeper than the data. */
export interface TileWindow {
    readonly x: number
    readonly y: number
    readonly size: number
}

/** How wide each road is drawn, in texels; 0 leaves it out. */
export type RoadWidths = (kind: RoadKind, link: boolean) => number

class Field {
    private readonly distance = new Float32Array(TILE_SIDE * TILE_SIDE).fill(FIELD_REACH)
    private inside: Uint8Array | null = null
    empty = true

    constructor(private readonly window: TileWindow) {}

    private point(v: number, from: number): number {
        return ((v - from) / this.window.size) * TILE_TEXELS + TILE_BORDER
    }

    /** The nearest `a`-`b` comes to each texel around it, less `half` the line's width. */
    private segment(ax: number, ay: number, bx: number, by: number, half: number): void {
        const reach = half + FIELD_REACH
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - reach))
        const x1 = Math.min(TILE_SIDE - 1, Math.ceil(Math.max(ax, bx) + reach))
        const y0 = Math.max(0, Math.floor(Math.min(ay, by) - reach))
        const y1 = Math.min(TILE_SIDE - 1, Math.ceil(Math.max(ay, by) + reach))
        if (x0 > x1 || y0 > y1) return
        const dx = bx - ax
        const dy = by - ay
        const length2 = dx * dx + dy * dy
        const within = reach * reach
        const distance = this.distance
        for (let y = y0; y <= y1; y++) {
            const py = y + 0.5 - ay
            for (let x = x0; x <= x1; x++) {
                const px = x + 0.5 - ax
                let t = length2 > 0 ? (px * dx + py * dy) / length2 : 0
                t = t < 0 ? 0 : t > 1 ? 1 : t
                const ex = px - dx * t
                const ey = py - dy * t
                const d2 = ex * ex + ey * ey
                if (d2 >= within) continue
                const d = Math.sqrt(d2) - half
                const at = y * TILE_SIDE + x
                if (d < distance[at]) distance[at] = d
            }
        }
        this.empty = false
    }

    lines(lines: readonly Float32Array[], width: number): void {
        const { x: wx, y: wy } = this.window
        for (const line of lines) {
            for (let i = 2; i < line.length; i += 2) {
                this.segment(this.point(line[i - 2], wx), this.point(line[i - 1], wy), this.point(line[i], wx), this.point(line[i + 1], wy), width / 2)
            }
        }
    }

    areas(polygons: readonly (readonly Float32Array[])[]): void {
        const { x: wx, y: wy } = this.window
        const rings: Float32Array[] = []
        for (const polygon of polygons) {
            const points = polygon.map((ring) => Float32Array.from(ring, (v, i) => this.point(v, i % 2 === 0 ? wx : wy)))
            if (points.length > 0 && touches(points[0])) rings.push(...points)
        }
        if (rings.length === 0) return
        const inside = (this.inside = filled(rings, TILE_SIDE, TILE_SIDE))
        const holds = (x: number, y: number) => {
            const ix = Math.floor(x)
            const iy = Math.floor(y)
            return ix >= 0 && iy >= 0 && ix < TILE_SIDE && iy < TILE_SIDE && inside[iy * TILE_SIDE + ix] === 1
        }
        for (const ring of rings) {
            for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
                const [ax, ay, bx, by] = [ring[j], ring[j + 1], ring[i], ring[i + 1]]
                const length = Math.hypot(bx - ax, by - ay)
                if (length === 0 || outside(ax, bx) || outside(ay, by)) continue
                // Two areas that share an edge read as one: a stretch with both its sides inside is no edge.
                const nx = ((by - ay) / length) * 0.75
                const ny = ((ax - bx) / length) * 0.75
                const pieces = Math.max(1, Math.ceil(length / 4))
                for (let k = 0; k < pieces; k++) {
                    const t0 = k / pieces
                    const t1 = (k + 1) / pieces
                    const mx = ax + ((bx - ax) * (t0 + t1)) / 2
                    const my = ay + ((by - ay) * (t0 + t1)) / 2
                    if (holds(mx + nx, my + ny) && holds(mx - nx, my - ny)) continue
                    this.segment(ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1, 0)
                }
            }
        }
        this.empty = false
    }

    /** Writes the field into every fourth byte of `out`, from `channel`. */
    write(out: Uint8Array, channel: number): void {
        const { distance, inside } = this
        const scale = 127.5 / FIELD_REACH
        for (let i = 0; i < distance.length; i++) {
            const d = inside !== null && inside[i] === 1 ? distance[i] : -distance[i]
            out[i * 4 + channel] = 127.5 + Math.max(-FIELD_REACH, Math.min(FIELD_REACH, d)) * scale + 0.5
        }
    }
}

function outside(a: number, b: number): boolean {
    return (a < -FIELD_REACH && b < -FIELD_REACH) || (a > TILE_SIDE + FIELD_REACH && b > TILE_SIDE + FIELD_REACH)
}

function touches(ring: Float32Array): boolean {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i < ring.length; i += 2) {
        minX = Math.min(minX, ring[i])
        maxX = Math.max(maxX, ring[i])
        minY = Math.min(minY, ring[i + 1])
        maxY = Math.max(maxY, ring[i + 1])
    }
    return maxX >= -FIELD_REACH && maxY >= -FIELD_REACH && minX <= TILE_SIDE + FIELD_REACH && minY <= TILE_SIDE + FIELD_REACH
}

/** Which cells of a `width` by `height` grid have their centre inside `rings` (holes wound the other way). */
export function filled(rings: readonly ArrayLike<number>[], width: number, height: number): Uint8Array {
    // Each edge turns the winding by one from where it crosses a row's centre; the sum along the row is the answer.
    const turns = new Int16Array((width + 1) * height)
    for (const ring of rings) {
        for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
            const ax = ring[j], ay = ring[j + 1], bx = ring[i], by = ring[i + 1]
            if (ay === by) continue
            const down = by > ay
            const top = Math.max(0, Math.ceil(Math.min(ay, by) - 0.5))
            const bottom = Math.min(height - 1, Math.ceil(Math.max(ay, by) - 0.5) - 1)
            const slope = (bx - ax) / (by - ay)
            for (let y = top; y <= bottom; y++) {
                const x = Math.ceil(ax + (y + 0.5 - ay) * slope - 0.5)
                turns[y * (width + 1) + Math.max(0, Math.min(width, x))] += down ? 1 : -1
            }
        }
    }
    const out = new Uint8Array(width * height)
    for (let y = 0; y < height; y++) {
        let winding = 0
        for (let x = 0; x < width; x++) {
            winding += turns[y * (width + 1) + x]
            if (winding !== 0) out[y * width + x] = 1
        }
    }
    return out
}

/** Paints one tile's ground. `borders` is the width of a country's border in texels; a state's is narrower. */
export function bakeGround(features: MapFeatures, window: TileWindow, widths: RoadWidths, borders: number): GroundRaster {
    const water = new Field(window)
    water.areas(features.water)
    const park = new Field(window)
    park.areas(features.park)
    const road = new Field(window)
    const highway = new Field(window)
    for (const group of features.roads) {
        const width = widths(group.kind, group.link)
        if (width > 0) (group.kind === "motorway" || group.kind === "trunk" ? highway : road).lines(group.lines, width)
    }
    const paint = new Uint8Array(TILE_SIDE * TILE_SIDE * 4)
    water.write(paint, 0)
    park.write(paint, 1)
    road.write(paint, 2)
    highway.write(paint, 3)

    const border = new Field(window)
    if (borders > 0) for (const b of features.boundaries) border.lines(b.lines, b.level === "country" ? borders : borders * 0.6)
    if (border.empty) return { paint, borders: null }
    const edges = new Uint8Array(TILE_SIDE * TILE_SIDE * 4)
    border.write(edges, 0)
    return { paint, borders: edges }
}

/** `[zoom, texels]` along which a road widens as a map zooms in; before the first it is not drawn. */
const DRAWN: Readonly<Record<RoadKind, readonly (readonly [number, number])[]>> = {
    motorway: [[4, 0.7], [6, 1], [9, 1.6], [12, 2.6], [14, 4.5]],
    trunk: [[5, 0.6], [8, 1.1], [12, 2.1], [14, 3.6]],
    primary: [[7, 0.6], [10, 1.1], [12, 1.7], [14, 3]],
    secondary: [[9, 0.6], [11, 0.9], [12, 1.2], [14, 2.4]],
    tertiary: [[10, 0.6], [12, 1], [14, 2]],
    street: [[12, 0.6], [13, 0.9], [14, 1.5]],
    service: [[13, 0.5], [14, 0.9]],
}
/** Kerb to kerb, in metres. */
const METERS: Readonly<Record<RoadKind, number>> = {
    motorway: 17, trunk: 14, primary: 13, secondary: 11, tertiary: 9.5, street: 7.5, service: 3.5,
}
const LINK = 0.6

/** Roads at their true width, on a tile `meters` across: a model of the place. */
export function trueWidths(meters: number): RoadWidths {
    return (kind, link) => ((METERS[kind] * (link ? LINK : 1)) / meters) * TILE_TEXELS
}

/** Roads wide enough to read at zoom `z`, and never narrower than they are: a map of the place. */
export function mapWidths(z: number, meters: number): RoadWidths {
    const real = trueWidths(meters)
    return (kind, link) => {
        const stops = DRAWN[kind]
        if (z < stops[0][0]) return 0
        let width = stops[stops.length - 1][1]
        for (let i = 1; i < stops.length; i++) {
            const [z0, w0] = stops[i - 1]
            const [z1, w1] = stops[i]
            if (z > z1) continue
            width = w0 + ((w1 - w0) * (z - z0)) / (z1 - z0)
            break
        }
        return Math.max(width * (link ? LINK + 0.1 : 1), real(kind, link))
    }
}
