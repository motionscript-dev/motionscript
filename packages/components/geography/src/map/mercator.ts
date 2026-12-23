/** Web Mercator, the projection map tiles are cut in. A world point is `[x, y]` from 0 to 1, x east from 180° W and y south from the top. */

export type WorldPoint = readonly [x: number, y: number]

/** Where Web Mercator stops: the latitude at which the world is square. */
export const MAX_LATITUDE = 85.0511287798066
/** The Earth's girth at the equator, in metres. */
export const EARTH = 40075016.68557849

const RAD = Math.PI / 180

export function clampLatitude(latitude: number): number {
    return Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude))
}

export function toWorld(longitude: number, latitude: number): [number, number] {
    const s = Math.sin(clampLatitude(latitude) * RAD)
    return [longitude / 360 + 0.5, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)]
}

export function toLongitude(x: number): number {
    return (x - 0.5) * 360
}

export function toLatitude(y: number): number {
    return Math.atan(Math.sinh((0.5 - y) * 2 * Math.PI)) / RAD
}

/** How many metres the whole world's width stands for at `latitude`: Mercator stretches the ground towards the poles. */
export function worldMeters(latitude: number): number {
    return EARTH * Math.cos(clampLatitude(latitude) * RAD)
}

export interface TileAddress {
    readonly z: number
    readonly x: number
    readonly y: number
}

/** A tile's name in the caches; `x` is folded into the one world the data has. */
export function tileKey(z: number, x: number, y: number): string {
    const n = 2 ** z
    return `${z}/${((x % n) + n) % n}/${y}`
}

/** Every tile of zoom `z` a box of world points touches, rows then columns. */
export function tilesWithin(z: number, minX: number, minY: number, maxX: number, maxY: number): TileAddress[] {
    const n = 2 ** z
    const out: TileAddress[] = []
    const y1 = Math.min(n - 1, Math.ceil(maxY * n) - 1)
    const x1 = Math.ceil(maxX * n) - 1
    for (let y = Math.max(0, Math.floor(minY * n)); y <= y1; y++) for (let x = Math.floor(minX * n); x <= x1; x++) out.push({ z, x, y })
    return out
}

/** Where a camera over the map looks, `zoom` counting doublings of a 512 px world. */
export interface MapView {
    readonly longitude: number
    readonly latitude: number
    readonly zoom: number
}

/**
 * The way from one view to another that feels like one move: it climbs until both ends are near, crosses, and comes down
 * (van Wijk and Nuij, "Smooth and efficient zooming and panning"). `size` is the picture's longer side in px. Moves the
 * shorter way round the world.
 */
export function flight(from: MapView, to: MapView, size: number): (t: number) => MapView {
    const RHO = 1.42
    const a = toWorld(from.longitude, from.latitude)
    let east = to.longitude - from.longitude
    east -= 360 * Math.round(east / 360)
    const b = toWorld(from.longitude + east, to.latitude)
    // Widths of the picture in world units at each end.
    const w0 = Math.max(1, size) / (512 * 2 ** from.zoom)
    const w1 = Math.max(1, size) / (512 * 2 ** to.zoom)
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const u1 = Math.hypot(dx, dy)
    const at = (s: number, width: number): MapView => ({
        longitude: toLongitude(a[0] + dx * s),
        latitude: toLatitude(a[1] + dy * s),
        zoom: Math.log2(Math.max(1, size) / (512 * width)),
    })
    // The ends exactly, so the values a command leaves are the ones it was given.
    const ended = (path: (t: number) => MapView) => (t: number): MapView => {
        if (t === 0) return from
        if (t === 1) return { longitude: from.longitude + east, latitude: to.latitude, zoom: to.zoom }
        return path(t)
    }
    if (u1 / Math.min(w0, w1) < 1e-4) return ended((t) => at(t, w0 * (w1 / w0) ** t))
    const r2 = RHO * RHO
    const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * u1 * u1) / (2 * w0 * r2 * u1)
    const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * u1 * u1) / (2 * w1 * r2 * u1)
    const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0)
    const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1)
    const length = (r1 - r0) / RHO
    return ended((t) => {
        const s = t * length
        const u = (w0 / r2) * (Math.cosh(r0) * Math.tanh(RHO * s + r0) - Math.sinh(r0))
        return at(u / u1, (w0 * Math.cosh(r0)) / Math.cosh(RHO * s + r0))
    })
}
