import { Geo, Graphics3D, Scene3D, Solid, finishUniforms, type FinishResolved, type Transform3D } from "@motionscript/sdk"
import { arrived } from "@motionscript/sdk/component"

import { BUILDING_ZOOM, CELLS } from "./bake"
import { LEVEL, NOTHING, blocks, heightOn, landforms, mapGround, sheet, type GroundTile, type Landform } from "./cache"
import { tileKey, toLatitude, type TileAddress } from "./mercator"
import { rampOf, solidOf } from "./paint"
import { marksOf } from "./state"
import { geoTiles } from "./tiles"
import type { GeoRoute } from "./route"
import { MAP_FOV, buildingCover, groundCover, project, lensTransform, scaledCamera, smooth, tilePlace, zoomAt, type CoverTile, type MapCamera } from "./camera"
import type { Daylight } from "./light"
import { mapPrograms, mapSurface } from "./map-shaders"

type Fills = Parameters<typeof solidOf>[0]
type Buffer = ReturnType<typeof Geo.buffer>

/** What the world is painted with. */
export interface MapPaint {
    readonly fill: Fills
    readonly water: Fills
    readonly park: Fills
    readonly road: Fills
    readonly highway: Fills
    readonly border: Fills
    readonly building: Fills
    readonly highlight: GeoRoute
    readonly highlightFill: Fills
    readonly rise: number
    readonly relief: number
    /** What the ground, buildings and trees are laid on in, in place of the light of day. */
    readonly finish?: FinishResolved | null
}

/** The zoom the ground's height is asked at: one a view keeps for long, so the camera does not step with its tiles. */
function groundZoom(zoom: number): number {
    return Math.max(0, Math.min(12, Math.floor(zoom) - 2))
}

export function groundTileAt(zoom: number, x: number, y: number): TileAddress {
    const z = groundZoom(zoom)
    const n = 2 ** z
    return { z, x: Math.floor(x * n), y: Math.max(0, Math.min(n - 1, Math.floor(y * n))) }
}

/** Metres over the sea at a world point, by the tiles in hand; 0 where none are. */
export function groundAt(zoom: number, x: number, y: number): number {
    const from = (t: TileAddress): number => {
        const key = tileKey(t.z, t.x, t.y)
        const form = landforms.peek(key)
        const above = () => (t.z === 0 ? 0 : from({ z: t.z - 1, x: Math.floor(t.x / 2), y: Math.floor(t.y / 2) }))
        if (!form) return above()
        const n = 2 ** t.z
        const own = heightOn(form, x * n - t.x, y * n - t.y)
        const come = comeIn(`geo:land:${key}`)
        return come < 1 ? above() * (1 - come) + own * come : own
    }
    return from(groundTileAt(zoom, x, y))
}

/** {@link arrived}, slowing at both ends. */
function comeIn(key: string): number {
    const t = arrived(key)
    return t * t * (3 - 2 * t)
}

/** A tile's own piece of something, or while it loads the part of the nearest tile above whose is here. */
interface Piece<T> {
    readonly of: T
    readonly up: number
    /** The square of that tile this one covers. */
    readonly window: [x: number, y: number, size: number, unused: number]
    /** How far it has come in. */
    readonly come: number
    /** How sure it is that nothing nearer comes: 0 while a tile below it loads, 1 where the set has none. */
    readonly last: number
}

/** The nearest tile at or above `t`, from `up` zooms up, that `shelf` holds. */
function pieceOf<T>(shelf: { peek(key: string): T | null | undefined }, name: string, t: TileAddress, from = 0): Piece<T> | null {
    let last = 1
    for (let up = from; up <= t.z; up++) {
        const n = 2 ** up
        const [x, y] = [Math.floor(t.x / n), Math.floor(t.y / n)]
        const key = tileKey(t.z - up, x, y)
        const of = shelf.peek(key)
        const come = of === undefined ? 0 : comeIn(`geo:${name}:${key}`)
        if (of) return { of, up, window: [t.x / n - x, t.y / n - y, 1 / n, 0], come, last }
        last *= come
    }
    return null
}

/** How much of a picture's roads and borders shows: standing in from far above they are slabs, not lines. */
const linesOf = ({ up, last }: Piece<GroundTile>) => Math.max(last, Math.min(1, Math.max(0, (3 - up) / 2)))

const BLANK: Piece<GroundTile> = { of: { paint: NOTHING, borders: NOTHING }, up: 0, window: [0, 0, 1, 0], come: 1, last: 1 }

/** What a tile is drawn with, over what, and how much of the first shows: its own fades in as it nears, and as it lands. */
function layers<T>(shelf: { peek(key: string): T | null | undefined }, name: string, t: CoverTile): { own: Piece<T>; under: Piece<T>; mix: number } | null {
    const own = pieceOf(shelf, name, t)
    if (!own) return null
    const mix = own.come * (own.up === 0 ? t.fade : 1)
    const under = mix < 1 ? pieceOf(shelf, name, t, Math.max(1, own.up + 1)) : null
    return under ? { own, under, mix } : { own, under: own, mix: 1 }
}

const PLAIN = sheet(1, null)
const BENDING = sheet(CELLS, null)
/** The shapes of tiles whose own is not here yet, or has just come, by the tile above it they are cut from. */
const cut = new WeakMap<Landform, Map<string, Buffer>>()

function heightsIn({ of, window: [x, y, size] }: Piece<Landform>): Float32Array {
    const side = CELLS + 1
    const heights = new Float32Array(side * side)
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) heights[j * side + i] = heightOn(of, x + (i / CELLS) * size, y + (j / CELLS) * size)
    return heights
}

/** The shape of a tile's ground, and how far it has moved there from the one it had before. */
function shapeOf(t: CoverTile, hills: boolean, bends: boolean): { geometry: Buffer; mix: number } {
    const own = hills ? pieceOf(landforms, "land", t) : null
    if (!own) return { geometry: bends || hills ? BENDING : PLAIN, mix: 1 }
    const fade = own.up === 0 ? t.fade : 1
    if (own.up === 0 && own.come >= 1) return { geometry: own.of.geometry, mix: fade }
    const before = own.come < 1 ? pieceOf(landforms, "land", t, own.up + 1) : null
    let cuts = cut.get(own.of)
    if (!cuts) cut.set(own.of, (cuts = new Map()))
    const key = `${tileKey(t.z, t.x, t.y)} ${own.come < 1 ? (before?.up ?? -1) : ""}`
    let geometry = cuts.get(key)
    if (!geometry) {
        const from = own.come >= 1 ? undefined : before ? heightsIn(before) : new Float32Array((CELLS + 1) ** 2)
        cuts.set(key, (geometry = sheet(CELLS, heightsIn(own), from)))
    }
    return { geometry, mix: own.come * fade }
}

type Numbers = Record<string, number | number[]>

/** The fields every shader of the world starts with (`AIR_FIELDS`). */
function airOf(c: MapCamera, d: Daylight, texel: number): Numbers {
    const of = (v: readonly number[], w = 0) => [v[0], v[1], v[2], w]
    return {
        sun: of(d.sun),
        sunColor: of(d.sunColor),
        sky: of(d.sky),
        bounce: of(d.ground),
        haze: of(d.haze),
        zenith: of(d.zenith, d.lighting),
        glow: of(d.glow, d.night),
        eye: of(c.eye, c.reach),
        planet: [c.radius, c.globe, c.globe === 0 ? 0 : 1 - smooth(4.6, 6.2, c.zoom), c.distance * 1.1],
        scale: [c.meter, Math.max(c.climb, 1e-12), c.drop, texel],
        ...NOWHERE,
    }
}

type Triple = [number, number, number]
/** A mesh that its shader puts in place on its own. */
const NOWHERE = { origin: [0, 0, 0, 0], unit: [1, 1, 1, 0] }

/** A mesh's place as the engine is told it, which fits its shadows to that, and as its shader takes it off again. */
function standing(position: Triple, scale: Triple): { uniforms: Numbers; transform: Transform3D } {
    return { uniforms: { origin: [...position, 0], unit: [...scale, 0] }, transform: { position, scale } }
}

/** How far a tile's ground lies from the height the camera is held at, at most, in px. */
const swingOf = (s: MapPaint, c: MapCamera) => (s.relief > 0 && geoTiles.has("terrain") ? Math.min(400 * c.climb, c.distance * 0.35) : 0)

/** What a finish is told, where the map's own height is the picture's. */
function finishOf(s: MapPaint, stage: number): Numbers {
    return s.finish ? { ...finishUniforms(s.finish), fxStage: stage } : {}
}

/**
 * Where a tile lies among the rest, in tiles, for a finish's texture to run across them. Over a town it is counted from
 * the nearest eighth of the world: from the world's own edge, the texture would be finer than the numbers hold.
 */
function placeAmong(t: TileAddress): number[] {
    const n = 2 ** t.z
    const every = t.z > 12 ? n / 8 : n
    const fold = (v: number) => (((v - every * 0.3125) % every) + every) % every
    return [fold(t.x), fold(t.y), 0, 0]
}

const UNLIT = { toneMapped: false } as const
/** A finish fades out far off, over what is behind the map. */
const FINISHED = { toneMapped: false, transparent: true, depthWrite: true } as const
/** Metres from crest to crest. */
const WAVE = 24
const EARTH = 40075016.68557849

function drawSky(g3: Graphics3D, air: Numbers): void {
    g3.mesh(SKY, mapSurface(mapPrograms(null).sky, { uniforms: air as never, depthTest: false, depthWrite: false, faces: "both", ...UNLIT }), { renderOrder: -1, shadow: false })
}
const SKY = Solid.sphere({ radius: 1, segments: 48 })

/** The zooms between which the shade at the foot of the buildings comes in. */
function footing(t: CoverTile, rise: number): number {
    return t.z < BUILDING_ZOOM ? 0 : (t.z === BUILDING_ZOOM ? t.fade : 1) * rise
}

function drawGround(g3: Graphics3D, s: MapPaint, c: MapCamera, air: Numbers, shadowed: number[], seconds: number, stage: number): void {
    const program = mapPrograms(s.finish).ground
    const fx = finishOf(s, stage)
    const hills = s.relief > 0 && geoTiles.has("terrain")
    const paints = {
        land: solidOf(s.fill),
        water: solidOf(s.water),
        park: solidOf(s.park),
        road: solidOf(s.road),
        highway: solidOf(s.highway),
        border: solidOf(s.border),
    }
    for (const t of groundCover(c)) {
        const paint = layers(mapGround, "ground", t) ?? { own: BLANK, under: BLANK, mix: 1 }
        const slope = hills ? layers(landforms, "land", t) : null
        const shape = shapeOf(t, hills, c.globe > 0)
        const place = tilePlace(c, t)
        const n = 2 ** t.z
        const waves = EARTH / WAVE / n
        const pole = (row: number) => Math.abs(toLatitude(row / n)) / 90
        const step = 2 ** (t.z - BUILDING_ZOOM)
        const stands = tileKey(BUILDING_ZOOM, Math.floor(t.x / step), Math.floor(t.y / step))
        const block = t.z >= BUILDING_ZOOM && s.building.length > 0 ? blocks.peek(stands) : null
        const frame = c.globe > 0 ? null : standing([place.x, -c.drop, place.z], [place.size, Math.max(c.climb, 1e-12), place.size])
        g3.mesh(
            shape.geometry,
            mapSurface(program, {
                uniforms: {
                    ...air,
                    ...frame?.uniforms,
                    ...fx,
                    ...(s.finish && { within: placeAmong(t) }),
                    ...paints,
                    a: paint.own.window,
                    b: paint.under.window,
                    leanA: slope?.own.window ?? BLANK.window,
                    leanB: slope?.under.window ?? BLANK.window,
                    feet: block ? [(t.x / step) % 1, (t.y / step) % 1, 1 / step, footing(t, s.rise) * comeIn(`geo:blocks:${stands}`)] : [0, 0, 0, 0],
                    tile: [place.x, place.z, place.size, place.size * 0.05],
                    turn: [(t.x / n - c.x) * 2 * Math.PI, t.y / n, 1 / n, t.y === 0 ? 1 : t.y === n - 1 ? -1 : 0],
                    middle: [c.sinLatitude, c.cosLatitude, linesOf(paint.own), linesOf(paint.under)],
                    ripple: [waves, seconds, (t.x * waves) % 4096, (t.y * waves) % 4096],
                    shadowed,
                    mixed: [paint.mix, hills ? 1 : 0, shape.mix, slope?.mix ?? 1],
                    lats: [pole(t.y), pole(t.y + 1), 0, 0],
                } as never,
                textures: {
                    paintA: paint.own.of.paint,
                    bordersA: paint.own.of.borders,
                    slopesA: slope?.own.of.slopes ?? LEVEL,
                    paintB: paint.under.of.paint,
                    bordersB: paint.under.of.borders,
                    slopesB: slope?.under.of.slopes ?? LEVEL,
                    feet: block?.contact ?? NOTHING,
                },
                faces: "both",
                ...(s.finish ? FINISHED : UNLIT),
            }),
            { ...frame?.transform, renderOrder: 0, shadow: "receive" },
        )
    }
}

/** The height a building's gradient ends at, in metres. */
const TALLEST = 220
/** Trees stand this near, in zooms: past it a park is its paint. */
const TREES_FROM = 14.3

function drawBlocks(g3: Graphics3D, s: MapPaint, c: MapCamera, air: Numbers, shadowed: number[], stage: number): void {
    const programs = mapPrograms(s.finish)
    const surface = s.finish ? FINISHED : UNLIT
    const fx = finishOf(s, stage)
    const swing = swingOf(s, c)
    const highlight = solidOf(s.highlightFill)
    const ramp = rampOf(s.building)
    const reach = Math.hypot(c.width, c.height) / 2
    const park = solidOf(s.park)
    // Leaves are a deeper green than the lawn under them.
    const tree = [park[0] * 0.70, park[1] * 0.80, park[2] * 0.66, park[3]]
    for (const t of buildingCover(c, BUILDING_ZOOM)) {
        const key = tileKey(t.z, t.x, t.y)
        const block = blocks.peek(key)
        if (!block) continue
        const { x, z, size } = tilePlace(c, t)
        const near = zoomAt(c, t.away)
        // The lens is held over ground at 0, and what stands about it on ground not far from that.
        const { uniforms, transform } = standing([x, 0, z], [size, size, size])
        const drawn = { ...transform, renderOrder: 0, shadow: true }
        const reach = swing / size
        const fields = {
            ...air,
            ...uniforms,
            ...fx,
            wave: [-x / size, -z / size, size / reach, 0],
            tile: [x, z, size, size / c.meter],
            near: [c.zoom, c.distance, arrived(`geo:blocks:${key}`), 0],
            shadowed,
            rise: s.rise,
        }
        const mesh = block.meshes[t.storeys]
        if (mesh && s.building.length > 0) {
            g3.mesh(
                mesh,
                mapSurface(programs.buildings, { uniforms: { ...fields, highlight, marks: marksOf(s.highlight, t, block.outlines), tallest: TALLEST } as never, textures: { ramp }, reach, ...surface }),
                drawn,
            )
        }
        if (block.trees && park[3] > 0 && near > TREES_FROM) {
            g3.mesh(block.trees, mapSurface(programs.trees, { uniforms: { ...fields, tree } as never, reach, ...surface }), drawn)
        }
    }
}

const SHADOW_TEXELS = 4096

/** Where the shadow map lies: over the near city, in steps that keep its texels still while the camera moves. */
function shadowBox(c: MapCamera, d: Daylight): { center: [number, number]; extent: number; texel: number } | null {
    if (c.zoom < 12.6) return null
    // Half its size, on a ladder of metres.
    const wanted = (c.distance * (1.15 + 0.9 * c.sinTilt)) / c.meter
    const extent = 2 ** (Math.ceil(Math.log2(wanted) * 2) / 2)
    const ahead = c.distance * 0.75 * c.sinTilt
    const step = (extent * 2 * 16) / SHADOW_TEXELS
    const metres = c.world / c.meter
    const snap = (px: number, at: number) => ((Math.round((at * metres + px / c.meter) / step) * step) / metres - at) * c.world
    return { center: [snap(c.sinBearing * ahead, c.x), snap(-c.cosBearing * ahead, c.y)], extent: extent * c.meter, texel: ((extent * 2) / SHADOW_TEXELS) * c.meter * (d.sun[1] > 0 ? 1 : 0) }
}

/** The whole picture but its names and what is placed on it. */
export function mapScene(s: MapPaint, camera: MapCamera, d: Daylight, seconds: number): Scene3D {
    const c = scaledCamera(camera, 2)
    const g3 = new Graphics3D()
    const risen = s.rise > 0 && s.building.length > 0
    const box = risen && d.lighting > 0 && !s.finish ? shadowBox(c, d) : null
    const air = airOf(c, d, box?.texel ?? 0)
    const shadowed = box ? [box.center[0], box.center[1], box.extent, 0] : [0, 0, 1, 0]
    if (!s.finish) drawSky(g3, air)
    drawGround(g3, s, c, air, shadowed, seconds, camera.height)
    drawBlocks(g3, s, c, air, shadowed, camera.height)
    const { position, quaternion } = lensTransform(c)
    const scene = new Scene3D().perspective({ fov: MAP_FOV, position, quaternion, near: c.distance * 0.02 }).tone({ mapping: "none" })
    if (box) {
        const [x, y, z] = d.sun
        const degrees = 180 / Math.PI
        scene.light({ type: "sun", intensity: 1, orbit: Math.atan2(z, x) * degrees, elevation: Math.atan2(y, Math.hypot(x, z)) * degrees, size: 0 })
        scene.shadows("high")
    }
    return scene.draw(g3)
}

/** A line of world points as path data in the picture, y down from its middle, laid over the ground; broken where it goes out of sight. */
export function routePaths(c: MapCamera, line: readonly (readonly [number, number])[], heightAt: (x: number, y: number) => number = () => 0): string {
    if (line.length < 2) return ""
    const shift = Math.round(line[0][0] - c.x)
    // Straight on the map is bent on the globe, and hills lie between a street's corners.
    const longest = c.globe > 0 ? 0.01 : (c.distance * 0.2) / c.world
    const points: [number, number][] = []
    line.forEach(([x, y], i) => {
        const [ax, ay] = i > 0 ? line[i - 1] : [x, y]
        const cuts = i > 0 ? Math.max(1, Math.min(64, Math.ceil(Math.hypot(x - ax, y - ay) / longest))) : 1
        for (let k = 1; k <= cuts; k++) points.push([ax + ((x - ax) * k) / cuts - shift, ay + ((y - ay) * k) / cuts])
    })
    const at = (x: number, y: number) => project(c, x, y, heightAt(x, y) * c.climb)
    const put = (p: { x: number; y: number }) => `${p.x.toFixed(2)} ${(-p.y).toFixed(2)}`
    let out = ""
    let open = false
    let last = at(...points[0])
    for (let i = 1; i < points.length; i++) {
        const next = at(...points[i])
        if (last.seen || next.seen) {
            let [a, b] = [last, next]
            if (last.seen !== next.seen) {
                // Where it passes the lens or the edge of the globe.
                let [inside, outside] = last.seen ? [0, 1] : [1, 0]
                let edge = last.seen ? last : next
                for (let k = 0; k < 10; k++) {
                    const m = (inside + outside) / 2
                    const p = at(points[i - 1][0] + (points[i][0] - points[i - 1][0]) * m, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * m)
                    if (p.seen) [inside, edge] = [m, p]
                    else outside = m
                }
                if (last.seen) b = edge
                else a = edge
            }
            out += `${open && last.seen ? "" : `M${put(a)}`}L${put(b)}`
            open = next.seen
        } else open = false
        last = next
    }
    return out
}
