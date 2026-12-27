import { MAX_LATITUDE, flight, toLatitude, toLongitude, toWorld, worldMeters, type MapView, type TileAddress } from "./mercator"

/**
 * A map's camera: what it sees, and where a place lands in the picture. Its scene is in px from the middle of the
 * picture, x east, y up and z south. The ground is flat near by; from afar it closes into a globe that touches the flat
 * map at its middle.
 */
export interface MapCamera {
    readonly width: number
    readonly height: number
    /** The world point in the middle of the picture. */
    readonly x: number
    readonly y: number
    readonly zoom: number
    /** The world's width in px, at the middle of the picture. */
    readonly world: number
    /** Px to a metre, there. */
    readonly meter: number
    /** How far the lens stands from the middle, in px. */
    readonly distance: number
    readonly sinBearing: number
    readonly cosBearing: number
    readonly sinTilt: number
    readonly cosTilt: number
    /** How much of a globe the ground is: 0 is flat, 1 is round. */
    readonly globe: number
    /** The globe's radius in px, and the latitude it is seen over. */
    readonly radius: number
    readonly sinLatitude: number
    readonly cosLatitude: number
    /** How far away, in px from the lens, the haze hides everything. */
    readonly reach: number
    /** Px a metre of ground height stands. */
    readonly climb: number
    /** Px everything is lowered by, so the ground in the middle stays in the middle. */
    readonly drop: number
    readonly eye: Point
}

export type Point = readonly [x: number, y: number, z: number]

/** The lens's vertical angle: narrow, as map apps have it, so towers lean without looming. */
export const MAP_FOV = 36.87
export const MAX_TILT = 85
export const MAX_ZOOM = 22
/** The zooms between which the globe opens into a flat map. */
const ROUND = 5
const FLAT = 6.5
/** Distances to the middle of the picture at which the haze is total, for none and all of it. */
const CLEAR_REACH = 34
const THICK_REACH = 7

export function smooth(from: number, to: number, v: number): number {
    const t = Math.max(0, Math.min(1, (v - from) / (to - from)))
    return t * t * (3 - 2 * t)
}

export interface CameraView extends MapView {
    readonly bearing: number
    readonly tilt: number
    readonly haze?: number
    readonly relief?: number
    /** How round the world is from afar, 0 to 1. */
    readonly globe?: number
}

/** `ground` is how high the land in the middle stands, in metres; a camera is made without it to ask. */
export function mapCamera(view: CameraView, width: number, height: number, ground: { middle: number; eye: number } = { middle: 0, eye: 0 }): MapCamera {
    const zoom = Math.max(0, Math.min(MAX_ZOOM, view.zoom))
    const [x, y] = toWorld(view.longitude, view.latitude)
    const world = 512 * 2 ** zoom
    const meter = world / worldMeters(view.latitude)
    const distance = height / 2 / Math.tan((MAP_FOV * Math.PI) / 360)
    const bearing = (view.bearing * Math.PI) / 180
    const [sinBearing, cosBearing] = [Math.sin(bearing), Math.cos(bearing)]
    // Leaning over a whole planet looks past it, so far out the same tilt leans less.
    const round = Math.max(0, Math.min(1, view.globe ?? 1))
    const tilt = (Math.max(0, Math.min(MAX_TILT, view.tilt)) * Math.PI / 180) * (1 - round * 0.6 * (1 - smooth(2.5, 9, zoom)))
    const [sinTilt, cosTilt] = [Math.sin(tilt), Math.cos(tilt)]
    const latitude = (Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, view.latitude)) * Math.PI) / 180
    // Where it opens the globe is as large as the map is there; further out it is one size from pole to pole.
    const matched = Math.log(1 / Math.cos(latitude))
    const scale = Math.exp(matched + (Math.log(1.25) - matched) * (1 - smooth(2.5, ROUND, zoom)))
    const climb = meter * Math.max(0, view.relief ?? 1)
    // Clear of a ridge the camera has backed into.
    const under = (ground.eye - ground.middle) * climb + distance * 0.06 - distance * cosTilt
    const lift = under > 0 ? under : 0
    const haze = Math.max(0, Math.min(1, view.haze ?? 0))
    return {
        width,
        height,
        x,
        y,
        zoom,
        world,
        meter,
        distance,
        sinBearing,
        cosBearing,
        sinTilt,
        cosTilt,
        globe: round * (1 - smooth(ROUND, FLAT, zoom)),
        radius: (world / (2 * Math.PI)) * scale,
        sinLatitude: Math.sin(latitude),
        cosLatitude: Math.cos(latitude),
        reach: distance * CLEAR_REACH * (THICK_REACH / CLEAR_REACH) ** haze,
        climb,
        drop: ground.middle * climb + lift,
        eye: [-sinBearing * sinTilt * distance, cosTilt * distance, cosBearing * sinTilt * distance],
    }
}

/** The same camera with `size` scene units to its distance: a scene thousands of units wide is past what shadow maps are made for. */
export function scaledCamera(c: MapCamera, size: number): MapCamera {
    const k = size / c.distance
    return {
        ...c,
        width: c.width * k,
        height: c.height * k,
        world: c.world * k,
        meter: c.meter * k,
        distance: size,
        radius: c.radius * k,
        reach: c.reach * k,
        climb: c.climb * k,
        drop: c.drop * k,
        eye: [c.eye[0] * k, c.eye[1] * k, c.eye[2] * k],
    }
}

/** A world point `up` px over the sea, as the scene has it. */
export function placeOf(c: MapCamera, x: number, y: number, up: number): Point {
    const flat: Point = [(x - c.x) * c.world, up - c.drop, (y - c.y) * c.world]
    if (c.globe === 0) return flat
    const [nx, ny, nz] = facing(c, x, y)
    const r = c.radius + up
    const g = c.globe
    const f = 1 - g
    return [flat[0] * f + nx * r * g, flat[1] * f + (ny * r - c.radius - c.drop) * g, flat[2] * f + nz * r * g]
}

/** The way out of the globe at a world point. */
function facing(c: MapCamera, x: number, y: number): Point {
    const east = (x - c.x) * 2 * Math.PI
    const north = Math.atan(Math.sinh((0.5 - y) * 2 * Math.PI))
    const [s, k] = [Math.sin(north), Math.cos(north)]
    const ahead = k * Math.cos(east)
    return [k * Math.sin(east), s * c.sinLatitude + ahead * c.cosLatitude, -(s * c.cosLatitude - ahead * c.sinLatitude)]
}

function toLens(c: MapCamera, [x, y, z]: Point): Point {
    const across = x * c.cosBearing + z * c.sinBearing
    const ahead = x * c.sinBearing - z * c.cosBearing
    return [across, ahead * c.cosTilt + y * c.sinTilt, c.distance + ahead * c.sinTilt - y * c.cosTilt]
}

/** Whether the globe's own curve hides a point of it; never on flat ground. */
function turnedAway(c: MapCamera, x: number, y: number, at: Point): boolean {
    if (c.globe < 0.5) return false
    const [nx, ny, nz] = facing(c, x, y)
    return nx * (c.eye[0] - at[0]) + ny * (c.eye[1] - at[1]) + nz * (c.eye[2] - at[2]) <= 0
}

export interface Landing {
    /** Px from the middle, y up. */
    readonly x: number
    readonly y: number
    /** How far from the lens along its axis, in px. */
    readonly away: number
    /** It lies ahead of the lens and on the near side of the globe. */
    readonly seen: boolean
}

/** Where a world point lands in the picture. */
export function project(c: MapCamera, x: number, y: number, up: number): Landing {
    const east = x - Math.round(x - c.x)
    const at = placeOf(c, east, y, up)
    const [lx, ly, away] = toLens(c, at)
    const near = c.distance * 0.02
    // A place behind the lens goes far off the same side, not back through the middle.
    const scale = c.distance / Math.max(away, near)
    return { x: lx * scale, y: ly * scale, away, seen: away > near && !turnedAway(c, east, y, at) }
}

/** The place under a point of the picture, on ground level with its middle; past the horizon, the furthest in sight. */
export function placeUnder(c: MapCamera, x: number, y: number): { longitude: number; latitude: number } {
    const dir = [x / c.distance, y / c.distance]
    // The ray in the scene: the lens's right, up and forward by what the picture's point is of each.
    const forward = dir[1] * c.cosTilt + c.sinTilt
    const down = c.cosTilt - dir[1] * c.sinTilt
    const ray: Point = [dir[0] * c.cosBearing + forward * c.sinBearing, -down, dir[0] * c.sinBearing - forward * c.cosBearing]
    const [ex, ey, ez] = c.eye
    let at: [number, number]
    if (c.globe >= 0.5) {
        const length = Math.hypot(...ray)
        const [rx, ry, rz] = ray.map((v) => v / length)
        const up = ey + c.radius
        const b = ex * rx + up * ry + ez * rz
        const over = b * b - (ex * ex + up * up + ez * ez - c.radius * c.radius)
        const t = -b - Math.sqrt(Math.max(over, 0))
        const p = [ex + rx * t, up + ry * t, ez + rz * t]
        const l = Math.hypot(p[0], p[1], p[2])
        const [nx, ny, nz] = p.map((v) => v / l)
        const s = Math.max(-1, Math.min(1, ny * c.sinLatitude - nz * c.cosLatitude))
        const ahead = ny * c.cosLatitude + nz * c.sinLatitude
        at = [c.x + Math.atan2(nx, ahead) / (2 * Math.PI), toWorld(0, (Math.asin(s) * 180) / Math.PI)[1]]
    } else {
        const t = c.eye[1] / Math.max(down, c.cosTilt * 0.04, 1e-3)
        at = [c.x + (ex + ray[0] * t) / c.world, c.y + (ez + ray[2] * t) / c.world]
    }
    // Between the two it is neither: walk to it from the nearer.
    for (let i = 0; c.globe > 0 && c.globe < 1 && i < 6; i++) {
        const e = 1e-5
        const [o, u, v] = [project(c, at[0], at[1], 0), project(c, at[0] + e, at[1], 0), project(c, at[0], at[1] + e, 0)]
        const [a, b2, d, f] = [(u.x - o.x) / e, (v.x - o.x) / e, (u.y - o.y) / e, (v.y - o.y) / e]
        const det = a * f - b2 * d
        if (Math.abs(det) < 1e-9) break
        const [mx, my] = [x - o.x, y - o.y]
        at = [at[0] + (f * mx - b2 * my) / det, at[1] + (a * my - d * mx) / det]
    }
    return { longitude: toLongitude(at[0]), latitude: Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, toLatitude(at[1]))) }
}

/** How fast detail falls off with distance: past 1, since ground at a slant is squeezed as well as small. */
const FALLOFF = 1.25

/** The zoom that is sharp at a point `away` from the lens. */
export function zoomAt(c: MapCamera, away: number): number {
    const nearer = Math.log2(c.distance / Math.max(away, c.distance * 0.02))
    return c.zoom + (nearer < 0 ? nearer * FALLOFF : nearer)
}

/** The nearest a tile comes to the lens; `null` when the picture misses it. `low` and `high` are px its ground may stand. */
function nearest(c: MapCamera, t: TileAddress, low: number, high: number): number | null {
    const n = 2 ** t.z
    const near = c.distance * 0.02
    // A little wider than the picture: a curved tile bulges between the points it is judged by.
    const wide = c.globe > 0 ? 1.12 : 1
    const halfX = (c.width / 2 / c.distance) * wide
    const halfY = (c.height / 2 / c.distance) * wide
    const cells = c.globe === 0 ? 1 : t.z < 4 ? 4 : 2
    const levels = low === high ? [low] : [low, high]
    // The bottom of the picture sees the nearest ground there is; what lies nearer is out of it.
    const first = c.globe > 0 ? near : (c.distance * c.cosTilt) / (c.cosTilt + (c.height / 2 / c.distance) * c.sinTilt)
    let min = Infinity
    let l = 0, r = 0, b = 0, a = 0, behind = 0, hidden = 0, count = 0
    const test = (x: number, y: number, up: number) => {
        const at = placeOf(c, x, y, up)
        const [lx, ly, away] = toLens(c, at)
        count++
        min = Math.min(min, away)
        if (away < near) behind++
        if (lx < -halfX * away) l++
        if (lx > halfX * away) r++
        if (ly < -halfY * away) b++
        if (ly > halfY * away) a++
        if (turnedAway(c, x, y, at)) hidden++
    }
    for (const up of levels) for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) test((t.x + i / cells) / n, (t.y + j / cells) / n, up)
    // The middle of the picture, or the nearest the tile comes to it.
    test(Math.max(t.x / n, Math.min((t.x + 1) / n, c.x)), Math.max(t.y / n, Math.min((t.y + 1) / n, c.y)), levels[0])
    if ([l, r, b, a, behind, hidden].includes(count)) return null
    return Math.max(min, first)
}

/** A tile to draw, and how far it has faded in over the one above it (1 is all of it). */
export interface CoverTile extends TileAddress {
    readonly fade: number
}

/** A tile fades in over this much of the zoom before it takes over. */
const FADE = 0.35
/** Beyond any real picture; it keeps a mistaken size from asking for the planet. */
const MOST_TILES = 320
/** The highest ground worth looking for above or below the middle's, in metres. */
const PEAK = 2500

/** The tiles that cover the picture as far as the haze lets it see: sharp near the lens, coarser and coarser away from it. */
export function groundCover(c: MapCamera): CoverTile[] {
    const out: CoverTile[] = []
    if (!(c.width > 0) || !(c.height > 0)) return out
    // No higher than the lens: a peak that hid the picture would hide it from every tile alike.
    const swing = Math.min(PEAK * c.climb, c.distance * 0.35, c.eye[1] * 0.6)
    const [low, high] = [c.drop - swing, c.drop + swing]
    const seen = (t: TileAddress): number | null => {
        // One turn of the world is all a globe has.
        if (c.globe > 0 && t.z > 1 && Math.abs((t.x + 0.5) / 2 ** t.z - c.x) > 0.5) return null
        const away = nearest(c, t, low, high)
        return away !== null && (away < c.reach || c.globe > 0) ? away : null
    }
    /** How much smaller than on the flat map a tile is on the globe, towards the poles. */
    const shrunk = (t: TileAddress): number => {
        if (c.globe === 0) return 0
        const y = Math.max(t.y / 2 ** t.z, Math.min((t.y + 1) / 2 ** t.z, 0.5))
        const k = (Math.cos((toLatitude(y) * Math.PI) / 180) * c.radius * 2 * Math.PI) / c.world
        return Math.log2(Math.max(k, 0.05)) * c.globe
    }
    const split = (t: TileAddress, fade: number, deeper: boolean) => {
        for (let i = 0; i < 4; i++) {
            const child = { z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) }
            if (deeper) visit(child)
            else if (seen(child) !== null) out.push({ ...child, fade })
        }
    }
    const visit = (t: TileAddress): void => {
        if (out.length >= MOST_TILES) return
        // Too large a piece of a globe bends too far to be drawn as one.
        if (t.z < 2) return split(t, 1, true)
        const away = seen(t)
        if (away === null) return
        const over = zoomAt(c, away) + shrunk(t) - t.z
        if (over >= 1 && t.z < MAX_ZOOM) split(t, 1, true)
        else if (over > 1 - FADE && t.z < MAX_ZOOM) split(t, (over - (1 - FADE)) / FADE, false)
        else out.push({ ...t, fade: 1 })
    }
    // A flat world repeats east and west until it fills the picture.
    const turns = c.globe > 0 ? 1 : Math.min(4, Math.ceil((Math.hypot(c.width, c.height) * 1.5) / c.world))
    for (let x = -turns; x <= turns; x++) visit({ z: 0, x, y: 0 })
    return out
}

/** The zoom at which a building this many metres tall has risen whole: towers are seen from far off, houses from close by. */
export function risenBy(height: number): number {
    return 14.9 - 2.1 * smooth(8, 140, height)
}
/** The zooms buildings above these heights are drawn from; the first draws them all. */
export const STOREYS = [0, 22, 70] as const
const TOWER = 320

export interface BuildingTile extends TileAddress {
    /** Which of `STOREYS` it is near enough for. */
    readonly storeys: 0 | 1 | 2
    readonly away: number
}

/** The tiles of zoom `z` whose buildings the picture shows, nearest first. */
export function buildingCover(c: MapCamera, z: number): BuildingTile[] {
    const out: BuildingTile[] = []
    const first = (storeys: number) => risenBy(STOREYS[storeys]) - 0.7
    if (c.zoom + 1 < first(2) || !(c.width > 0) || !(c.height > 0)) return out
    const swing = Math.min(400 * c.climb, c.distance * 0.35)
    const visit = (t: TileAddress): void => {
        const away = nearest(c, t, c.drop - swing, c.drop + swing + TOWER * c.meter)
        if (away === null || away > c.reach || out.length >= MOST_TILES) return
        const sharp = zoomAt(c, away)
        if (sharp < first(2)) return
        if (t.z === z) out.push({ ...t, away, storeys: sharp >= first(0) ? 0 : sharp >= first(1) ? 1 : 2 })
        else for (let i = 0; i < 4; i++) visit({ z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) })
    }
    visit({ z: 0, x: 0, y: 0 })
    return out.sort((a, b) => a.away - b.away)
}

export interface FlightView extends MapView {
    readonly bearing: number
    readonly tilt: number
}

/** One view to another as one move, turning the shorter way round. What `to` leaves out stays as it is. */
export function flightTo(from: FlightView, to: Partial<FlightView>, size: number, maxTilt: number): (t: number) => FlightView {
    const path = flight(from, {
        longitude: to.longitude ?? from.longitude,
        latitude: Math.max(-85, Math.min(85, to.latitude ?? from.latitude)),
        zoom: Math.max(0, Math.min(MAX_ZOOM, to.zoom ?? from.zoom)),
    }, size)
    const turn = to.bearing === undefined ? 0 : to.bearing - from.bearing - 360 * Math.round((to.bearing - from.bearing) / 360)
    const lean = to.tilt === undefined ? 0 : Math.max(0, Math.min(maxTilt, to.tilt)) - from.tilt
    return (t) => ({ ...path(t), bearing: from.bearing + turn * t, tilt: from.tilt + lean * t })
}

/** Where a tile lies in the scene, its north-west corner from the middle, and how wide it is. */
export function tilePlace(c: MapCamera, t: TileAddress): { x: number; z: number; size: number } {
    const n = 2 ** t.z
    return { x: (t.x / n - c.x) * c.world, z: (t.y / n - c.y) * c.world, size: c.world / n }
}

/** The lens as a 3D camera of its scene. */
export function lensTransform(c: MapCamera): { position: [number, number, number]; quaternion: { x: number; y: number; z: number; w: number } } {
    const half = (Math.asin(Math.max(-1, Math.min(1, c.sinTilt))) - Math.PI / 2) / 2
    const turn = -Math.atan2(c.sinBearing, c.cosBearing) / 2
    const [sx, cx, sy, cy] = [Math.sin(half), Math.cos(half), Math.sin(turn), Math.cos(turn)]
    return {
        position: [...c.eye],
        quaternion: { x: cy * sx, y: sy * cx, z: -sy * sx, w: cy * cx },
    }
}
