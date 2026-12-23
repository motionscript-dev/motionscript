import { toLatitude, toLongitude, toWorld, worldMeters, type MapView, type TileAddress, type WorldPoint } from "./mercator"

/** A map's camera over the flat ground: what it sees, and where a place lands in the picture. */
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
}

/** The lens's vertical angle: narrow, as map apps have it, so towers lean without looming. */
export const MAP_FOV = 36.87
export const MAX_TILT = 60
export const MAX_ZOOM = 22

export function mapCamera(view: MapView & { readonly bearing: number; readonly tilt: number }, width: number, height: number): MapCamera {
    const zoom = Math.max(0, Math.min(MAX_ZOOM, view.zoom))
    const [x, y] = toWorld(view.longitude, view.latitude)
    const world = 512 * 2 ** zoom
    const bearing = (view.bearing * Math.PI) / 180
    const tilt = (Math.max(0, Math.min(MAX_TILT, view.tilt)) * Math.PI) / 180
    return {
        width,
        height,
        x,
        y,
        zoom,
        world,
        meter: world / worldMeters(view.latitude),
        distance: height / 2 / Math.tan((MAP_FOV * Math.PI) / 360),
        sinBearing: Math.sin(bearing),
        cosBearing: Math.cos(bearing),
        sinTilt: Math.sin(tilt),
        cosTilt: Math.cos(tilt),
    }
}

/** A point `dx` px east, `dz` px south and `up` px over the middle, as the lens has it: across, up, and away along its axis. */
function toLens(c: MapCamera, dx: number, dz: number, up: number): [number, number, number] {
    const across = dx * c.cosBearing + dz * c.sinBearing
    const ahead = dx * c.sinBearing - dz * c.cosBearing
    return [across, ahead * c.cosTilt + up * c.sinTilt, c.distance + ahead * c.sinTilt - up * c.cosTilt]
}

/** How far east of the middle a world point is, the shorter way round. */
function eastOf(c: MapCamera, x: number): number {
    const d = x - c.x
    return d - Math.round(d)
}

/** Where a place lands: px from the middle, y up. `up` is its height over the ground in metres. */
export function project(c: MapCamera, longitude: number, latitude: number, up = 0): { x: number; y: number } {
    const [x, y] = toWorld(longitude, latitude)
    return projectWorld(c, eastOf(c, x) * c.world, (y - c.y) * c.world, up * c.meter)
}

function projectWorld(c: MapCamera, dx: number, dz: number, up: number): { x: number; y: number } {
    const [x, y, away] = toLens(c, dx, dz, up)
    // A place behind the lens goes far off the same side, not back through the middle.
    const scale = c.distance / Math.max(away, c.distance * 0.02)
    return { x: x * scale, y: y * scale }
}

/** The place under a point of the picture, px from the middle, y up. */
export function unproject(c: MapCamera, x: number, y: number): { longitude: number; latitude: number } {
    const facing = c.distance * c.cosTilt - y * c.sinTilt
    const ahead = facing > 0 ? (y * c.distance) / facing : 0
    const across = (x * (c.distance + ahead * c.sinTilt)) / c.distance
    return {
        longitude: toLongitude(c.x + (across * c.cosBearing + ahead * c.sinBearing) / c.world),
        latitude: toLatitude(c.y + (across * c.sinBearing - ahead * c.cosBearing) / c.world),
    }
}

/** The px a tile's corners span from the middle, and how near the lens it comes. */
function box(c: MapCamera, t: TileAddress): { left: number; top: number; size: number } {
    const n = 2 ** t.z
    return { left: (t.x / n - c.x) * c.world, top: (t.y / n - c.y) * c.world, size: c.world / n }
}

/** The nearest a tile standing `up` px high comes to the lens, along its axis; `null` when the picture misses it. */
function nearest(c: MapCamera, t: TileAddress, up: number): number | null {
    const { left, top, size } = box(c, t)
    const near = c.distance * 0.02
    const halfX = c.width / 2 / c.distance
    const halfY = c.height / 2 / c.distance
    let min = Infinity
    // How many corners lie beyond each side of the picture: all of them beyond one side is out of sight.
    let l = 0, r = 0, b = 0, a = 0, behind = 0
    const corners = up > 0 ? 8 : 4
    for (let i = 0; i < corners; i++) {
        const [x, y, away] = toLens(c, left + (i & 1 ? size : 0), top + (i & 2 ? size : 0), i & 4 ? up : 0)
        min = Math.min(min, away)
        if (away < near) behind++
        if (x < -halfX * away) l++
        if (x > halfX * away) r++
        if (y < -halfY * away) b++
        if (y > halfY * away) a++
    }
    if (l === corners || r === corners || b === corners || a === corners || behind === corners) return null
    return Math.max(min, near)
}

/** The zoom that shows a point `away` from the lens at a px to a texel. */
function sharpness(c: MapCamera, away: number): number {
    return c.zoom + Math.log2(c.distance / away)
}

/** A tile to draw, and how far it has faded in over the one above it (1 is all of it). */
export interface CoverTile extends TileAddress {
    readonly fade: number
}

/** A tile fades in over this much of the zoom before it takes over. */
const FADE = 0.35
/** Beyond any real picture; it keeps a mistaken size from asking for the planet. */
const MOST_TILES = 256

/** The tiles that cover the picture, each as sharp as its distance asks: nearer ones deeper, the far ones shallower. */
export function groundCover(c: MapCamera): CoverTile[] {
    const out: CoverTile[] = []
    if (!(c.width > 0) || !(c.height > 0)) return out
    const split = (t: TileAddress, fade: number, deeper: boolean) => {
        for (let i = 0; i < 4; i++) {
            const child = { z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) }
            if (deeper) visit(child)
            else if (nearest(c, child, 0) !== null) out.push({ ...child, fade })
        }
    }
    const visit = (t: TileAddress): void => {
        const away = nearest(c, t, 0)
        if (away === null || out.length >= MOST_TILES) return
        const over = sharpness(c, away) - t.z
        if (over >= 1 && t.z < MAX_ZOOM) split(t, 1, true)
        else if (over > 1 - FADE && t.z < MAX_ZOOM) split(t, (over - (1 - FADE)) / FADE, false)
        else out.push({ ...t, fade: 1 })
    }
    // The world repeats east and west until it fills the picture.
    const reach = Math.ceil(((Math.hypot(c.width, c.height) / 2) * 3) / c.world)
    for (let x = -Math.min(reach, 4); x <= Math.min(reach, 4); x++) visit({ z: 0, x, y: 0 })
    return out
}

/** The zoom at which buildings start to show and the one at which they stand whole. */
export const BUILDINGS_FROM = 13.5
export const BUILDINGS_WHOLE = 14.3
/** Towers near the lens rise into a picture that misses their feet: room for one this tall, in metres. */
const TOWER = 300

/** The tiles of zoom `z` whose buildings the picture shows. */
export function buildingCover(c: MapCamera, z: number): TileAddress[] {
    const out: TileAddress[] = []
    if (c.zoom < BUILDINGS_FROM || !(c.width > 0) || !(c.height > 0)) return out
    const visit = (t: TileAddress): void => {
        const away = nearest(c, t, TOWER * c.meter)
        if (away === null || sharpness(c, away) < BUILDINGS_FROM || out.length >= MOST_TILES) return
        if (t.z === z) out.push(t)
        else for (let i = 0; i < 4; i++) visit({ z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) })
    }
    visit({ z: 0, x: 0, y: 0 })
    return out
}

/** Where a tile lies in the picture's px, its north-west corner from the middle, and how wide it is. */
export function tilePlace(c: MapCamera, t: TileAddress): { x: number; z: number; size: number } {
    const { left, top, size } = box(c, t)
    return { x: left, z: top, size }
}

/** The lens as a 3D camera over a ground of x east, y up and z south, in px from the middle. */
export function lensTransform(c: MapCamera): { position: [number, number, number]; quaternion: { x: number; y: number; z: number; w: number } } {
    const half = (Math.asin(Math.max(-1, Math.min(1, c.sinTilt))) - Math.PI / 2) / 2
    const turn = -Math.atan2(c.sinBearing, c.cosBearing) / 2
    const [sx, cx, sy, cy] = [Math.sin(half), Math.cos(half), Math.sin(turn), Math.cos(turn)]
    return {
        position: [-c.sinBearing * c.sinTilt * c.distance, c.cosTilt * c.distance, c.cosBearing * c.sinTilt * c.distance],
        quaternion: { x: cy * sx, y: sy * cx, z: -sy * sx, w: cy * cx },
    }
}

/** A line over the ground as path data in the picture, y down from its middle; broken where it passes behind the lens. */
export function routePaths(c: MapCamera, line: readonly WorldPoint[]): string {
    if (line.length < 2) return ""
    const near = c.distance * 0.05
    // The whole line moves to the world nearest the middle, by its first point.
    const shift = Math.round(line[0][0] - c.x)
    const lens = line.map(([x, y]) => toLens(c, (x - shift - c.x) * c.world, (y - c.y) * c.world, 0))
    const put = ([x, y, away]: readonly [number, number, number]) => `${((x * c.distance) / away).toFixed(2)} ${((-y * c.distance) / away).toFixed(2)}`
    let out = ""
    let open = false
    for (let i = 1; i < lens.length; i++) {
        let [a, b] = [lens[i - 1], lens[i]]
        if (a[2] < near && b[2] < near) {
            open = false
            continue
        }
        const crossing = (): [number, number, number] => {
            const t = (near - a[2]) / (b[2] - a[2])
            return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, near]
        }
        const ends = b[2] < near
        if (a[2] < near) {
            a = crossing()
            open = false
        } else if (ends) b = crossing()
        out += `${open ? "" : `M${put(a)}`}L${put(b)}`
        open = !ends
    }
    return out
}
