import {
    Fills,
    Geo,
    Graphics2D,
    Graphics3D,
    Paint,
    Scene3D,
    Shapes,
    Types,
    component2d,
    finishUniforms,
    type FinishResolved,
    type Loader,
    type NodeOf,
    type Size2D,
    type Values,
    // Named so this component's emitted type reaches the shape surface it spreads through the sdk, not core.
    type ChildPlane,
    type CornerRadiusResolved as _CornerRadiusResolved,
    type CornerStyleResolved as _CornerStyleResolved,
    type Fill as _Fill,
    type FillResolved as _FillResolved,
    type Finish as _Finish,
    type Node2D as _Node2D,
    type Node2DProps as _Node2DProps,
    type RectCornerRadius as _RectCornerRadius,
    type RectCornerStyle as _RectCornerStyle,
    type Shadow as _Shadow,
    type ShadowResolved as _ShadowResolved,
    type Stroke as _Stroke,
    type StrokeResolved as _StrokeResolved,
    type Vector2 as _Vector2,
} from "@motionscript/sdk"

import { hinted } from "../globe/scene"
import type { BuildingMesh } from "./buildings"
import { BEHIND, BUILDING_ZOOM, LEVEL, buildings, mapGround, relief, type GroundTile } from "./cache"
import { flight, tileKey, type TileAddress, type WorldPoint } from "./mercator"
import { buildingColors } from "./model"
import { rampOf, solidOf } from "./paint"
import { normalizeRoute, routeLine, trimLine, type GeoRoute } from "./route"
import { mapPrograms, mapSurface } from "./shaders"
import { FRACTION, mapCommands, mapPaints, marksOf } from "./state"
import { geoTiles } from "./tiles"
import {
    BUILDINGS_FROM,
    BUILDINGS_WHOLE,
    MAP_FOV,
    MAX_TILT,
    MAX_ZOOM,
    buildingCover,
    groundCover,
    lensTransform,
    mapCamera,
    project,
    routePaths,
    tilePlace,
    unproject,
    type MapCamera,
} from "./view"

const { overlay: _overlay, start: _start, end: _end, ...paintState } = Paint.state
const { overlayTo: _overlayTo, progressTo: _progressTo, ...paintCommands } = Paint.commands

const mapState = {
    ...mapPaints,
    longitude: Types.number(-71.064, { step: 0.01, unit: "°" }),
    latitude: Types.number(42.3555, { min: -85, max: 85, step: 0.01, unit: "°" }),
    /** Doublings of a world 512 px wide: 4 is a country, 10 a city, 15 a neighbourhood. */
    zoom: Types.number(12, { min: 0, max: MAX_ZOOM, step: 0.1 }),
    /** The way that is up, clockwise from north. */
    bearing: Types.number(0, { step: 1, unit: "°" }),
    /** How far the camera leans from straight above. */
    tilt: Types.number(0, { min: 0, max: MAX_TILT, step: 1, unit: "°" }),
    /** Lines between countries and between states. */
    border: Types.fill("#a89aa8", { types: ["solid"], blend: false }),
    /** Light and shade over the mountains, where there is `terrain`: 0 is none. */
    relief: Types.number(0.5, FRACTION),
    start: Types.number(0, FRACTION),
    end: Types.number(1, FRACTION),
}

type MapValues = Values<typeof mapState> & { readonly fill: readonly _FillResolved[]; readonly finish?: FinishResolved | null }

// Loading is worked out before the box is laid out: a side that fills its parent is taken to be this long.
const FILLED = 1920

function sizeOf(s: { readonly width: unknown; readonly height: unknown }): Size2D {
    const side = (v: unknown) => (typeof v === "number" ? v : FILLED)
    return { width: side(s.width), height: side(s.height) }
}

function empty(fill: readonly _FillResolved[]): boolean {
    return solidOf(fill)[3] === 0
}

function loadMap(loader: Loader, s: MapValues & { readonly width: unknown; readonly height: unknown }): void {
    if (!geoTiles.has("map") && !geoTiles.has("buildings") && !geoTiles.has("terrain")) return
    const { width, height } = sizeOf(s)
    const c = mapCamera(s, width, height)
    const shaded = s.relief > 0 && geoTiles.has("terrain")
    const declare = (key: string) => {
        loader.task(`geo:ground:${key}`, mapGround.loader(key), BEHIND)
        if (shaded) loader.task(`geo:relief:${key}`, relief.loader(key), BEHIND)
    }
    for (const t of groundCover(c)) {
        declare(tileKey(t.z, t.x, t.y))
        if (t.fade < 1) declare(tileKey(t.z - 1, Math.floor(t.x / 2), Math.floor(t.y / 2)))
    }
    if (s.building.length > 0) {
        for (const t of buildingCover(c, BUILDING_ZOOM)) {
            const key = tileKey(t.z, t.x, t.y)
            loader.task(`geo:buildings:${key}`, buildings.loader(key), BEHIND)
        }
    }
}

const QUAD = Geo.buffer({
    position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1]),
    normal: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    uv: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    index: new Uint32Array([0, 3, 1, 0, 2, 3]),
    staticData: true,
})

interface Picture {
    readonly ground: GroundTile
    readonly hill: GroundTile["paint"]
    /** The part of its tile that is wanted: a corner and a size, in fractions. */
    readonly window: [x: number, y: number, size: number, unused: number]
}

/** The picture of a tile, or while it loads the part of the nearest tile above that is here. */
function pictureOf(t: TileAddress, shaded: boolean): Picture | null {
    for (let up = 0; up <= t.z; up++) {
        const n = 2 ** up
        const [x, y] = [Math.floor(t.x / n), Math.floor(t.y / n)]
        const key = tileKey(t.z - up, x, y)
        const ground = mapGround.peek(key)
        if (!ground) continue
        return { ground, hill: (shaded && relief.peek(key)) || LEVEL, window: [t.x / n - x, t.y / n - y, 1 / n, 0] }
    }
    return null
}

const raised = new WeakMap<BuildingMesh, ReturnType<typeof Geo.buffer>>()

/** A tile's buildings on flat ground, as the renderer takes them: the same arrays every frame. */
function raisedOf(mesh: BuildingMesh): ReturnType<typeof Geo.buffer> {
    let geometry = raised.get(mesh)
    if (!geometry) {
        const { position, normal, centre: uv, index } = mesh
        geometry = Geo.buffer({ position, normal, uv, color: buildingColors(mesh, null), index, staticData: true })
        raised.set(mesh, geometry)
    }
    return geometry
}

const CLEAR = [0, 0, 0, 0]

/** What a finish is told, where the map's own height is the picture's. */
function finishOf(s: MapValues, c: MapCamera): Record<string, number | number[]> {
    return s.finish ? { ...finishUniforms(s.finish), fxStage: c.height } : {}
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

/** The land as a finish lays it on with the rest; left to the node's own fill when it is more than a colour. */
function landOf(fill: readonly _FillResolved[]): number[] {
    const land = solidOf(fill)
    return land[3] >= 1 && fill.every((layer) => layer.type === "solid" && layer.blend === undefined) ? land : CLEAR
}

function drawGround(g3: Graphics3D, s: MapValues, c: MapCamera): void {
    const shaded = s.relief > 0 && geoTiles.has("terrain")
    const colors = {
        water: solidOf(s.water),
        park: solidOf(s.park),
        road: solidOf(s.road),
        highway: solidOf(s.highway),
        border: solidOf(s.border),
        relief: s.relief,
        ...(s.finish && { land: landOf(s.fill), ...finishOf(s, c) }),
    }
    const { mapGround: program } = mapPrograms(s.finish)
    for (const t of groundCover(c)) {
        const own = pictureOf(t, shaded)
        if (!own) continue
        const under = t.fade < 1 ? pictureOf({ z: t.z - 1, x: Math.floor(t.x / 2), y: Math.floor(t.y / 2) }, shaded) : null
        const [x, y, size] = under?.window ?? CLEAR
        const half = size / 2
        const { x: left, z: top, size: side } = tilePlace(c, t)
        g3.mesh(
            QUAD,
            mapSurface(program, {
                uniforms: {
                    ...colors,
                    ...(s.finish && { tile: placeAmong(t) }),
                    a: own.window,
                    b: under ? [x + (t.x - Math.floor(t.x / 2) * 2) * half, y + (t.y - Math.floor(t.y / 2) * 2) * half, half, 0] : own.window,
                    fade: under ? t.fade : 1,
                },
                textures: {
                    paintA: own.ground.paint,
                    bordersA: own.ground.borders,
                    hillA: own.hill,
                    paintB: (under ?? own).ground.paint,
                    bordersB: (under ?? own).ground.borders,
                    hillB: (under ?? own).hill,
                },
                transparent: true,
                depthWrite: false,
                depthTest: false,
                toneMapped: false,
                faces: "both",
            }),
            { position: [left, 0, top], scale: side, renderOrder: 0, shadow: false },
        )
    }
}

function drawBuildings(g3: Graphics3D, s: MapValues, c: MapCamera): void {
    const cover = buildingCover(c, BUILDING_ZOOM).flatMap((t) => {
        const mesh = buildings.peek(tileKey(t.z, t.x, t.y))
        return mesh ? [{ t, mesh }] : []
    })
    if (cover.length === 0) return
    // The gradient spans the whole city's heights, not each tile's: a tile coming into view must not recolour the rest.
    const highlight = solidOf(s.highlightFill)
    const ramp = rampOf(s.building)
    const reach = Math.hypot(c.width, c.height) / 2
    const { mapBuildings: program } = mapPrograms(s.finish)
    const fx = finishOf(s, c)
    for (const { t, mesh } of cover) {
        const { x, z, size } = tilePlace(c, t)
        g3.mesh(
            raisedOf(mesh),
            mapSurface(program, {
                uniforms: {
                    ...fx,
                    wave: [-x / size, -z / size, size / reach, 0],
                    highlight,
                    marks: marksOf(s.highlight, t),
                    rise: s.rise,
                    lift: smooth(BUILDINGS_FROM, BUILDINGS_WHOLE, c.zoom),
                    tallest: TALLEST,
                    meters: size / c.meter,
                    zoom: c.zoom,
                    lens: c.distance,
                    first: BUILDINGS_FROM,
                    whole: BUILDINGS_WHOLE,
                },
                textures: { ramp },
                reach: (mesh.tallest * c.meter) / size,
                transparent: true,
                depthWrite: true,
                toneMapped: false,
            }),
            { position: [x, 0, z], scale: size, renderOrder: 1, shadow: false },
        )
    }
}

/** The height a building's gradient ends at, in metres. */
const TALLEST = 220

function smooth(from: number, to: number, v: number): number {
    const t = Math.max(0, Math.min(1, (v - from) / (to - from)))
    return t * t * (3 - 2 * t)
}

function sceneOf(s: MapValues, c: MapCamera): Scene3D | null {
    const g3 = new Graphics3D()
    if (![s.water, s.park, s.road, s.highway, s.border].every(empty) || s.relief > 0) drawGround(g3, s, c)
    if (s.building.length > 0) drawBuildings(g3, s, c)
    if (g3.ops().length === 0) return null
    const { position, quaternion } = lensTransform(c)
    return new Scene3D().perspective({ fov: MAP_FOV, position, quaternion, near: c.distance * 0.02, far: c.distance * 8 }).draw(g3)
}

interface Kept {
    route: { places: GeoRoute; line: WorldPoint[] } | null
}

const kept = new WeakMap<object, Kept>()

function lineOf(s: MapValues): WorldPoint[] {
    let own = kept.get(s)
    if (!own) kept.set(s, (own = { route: null }))
    if (own.route?.places !== s.route) own.route = { places: s.route, line: routeLine(normalizeRoute(s.route)) }
    return trimLine(own.route.line, s.start, s.end)
}

function planeOf(c: MapCamera): ChildPlane {
    return {
        toOffset: (longitude, latitude) => project(c, longitude, latitude),
        toCoords: (x, y) => {
            const at = unproject(c, x, y)
            return { x: at.longitude, y: at.latitude }
        },
    }
}

/**
 * A map of anywhere, drawn from your own tiles: streets, parks and water in the colours you choose, buildings that
 * stand up when it tilts, and a camera that flies from one place to the next.
 *
 *   <GeoMap longitude={-71.064} latitude={42.3555} zoom={14.5} tilt={50} bearing={20} fill="#f1e7db" />
 *
 * `fill` is the land. `finish` lays the land, water, parks and buildings on; streets, borders and the route stay lines. `water`, `park`, `road`, `highway`, `border` and `building` paint the rest, and an empty one is
 * left out. A child's `x` is its longitude and its `y` its latitude, so a label or a pin stays on its place through
 * every move. `route` runs a line through places and `progressTo` draws it on.
 *
 * The tiles come from `geoTiles.use(…)`, called once before rendering. Give the map a width and a height in px where
 * you can: only the tiles it shows are loaded.
 */
export const GeoMap = component2d({
    key: "geoMap",
    state: { ...paintState, ...Shapes.corners, ...mapState },
    defaults: { fill: "#f1e7db", width: "fill", height: "fill" },
    load: (loader, state) => loadMap(loader, state),
    commands: {
        ...paintCommands,
        ...mapCommands,
        borderTo: { args: ["border"] },
        /** Bring the light and shade of the mountains up (1) or take it away (0). */
        reliefTo: { args: ["relief"] },
        /** Fly there as one move: out until both places are near, across, and in. A value left out stays as it is. */
        flyTo: {
            args: {
                longitude: hinted(-71.064),
                latitude: hinted(42.3555),
                zoom: Types.custom<number | undefined>(undefined, { default: 14, min: 0, max: MAX_ZOOM, step: 0.1 } as never),
                bearing: hinted(0),
                tilt: hinted(45),
            },
            run: (timeline, s) => {
                const { longitude, latitude, zoom, bearing, tilt } = timeline.args
                const from = { longitude: s.longitude, latitude: s.latitude, zoom: s.zoom, bearing: s.bearing, tilt: s.tilt }
                const to = {
                    longitude: longitude ?? from.longitude,
                    latitude: Math.max(-85, Math.min(85, latitude ?? from.latitude)),
                    zoom: Math.max(0, Math.min(MAX_ZOOM, zoom ?? from.zoom)),
                }
                const { width, height } = timeline.node.size
                const path = flight(from, to, Math.max(width, height) || FILLED)
                // The shorter way round.
                const turn = bearing === undefined ? 0 : bearing - from.bearing - 360 * Math.round((bearing - from.bearing) / 360)
                const lean = tilt === undefined ? 0 : Math.max(0, Math.min(MAX_TILT, tilt)) - from.tilt
                return timeline.animate((t) => ({ ...path(t), bearing: from.bearing + turn * t, tilt: from.tilt + lean * t }))
            },
        },
    },
    // Its children are placed on it, not measured into it: a side that hugs has nothing to hug.
    measure: () => ({ width: 0, height: 0 }),
    layout: (box, state, children) => {
        const plane = planeOf(mapCamera(state, box.width, box.height))
        return children.map((child) => {
            const { width, height } = child.measure({ width: box.width, height: box.height })
            return { x: 0, y: 0, width, height, plane }
        })
    },
    plane: (box, state) => planeOf(mapCamera(state, box.width, box.height)),
    render: (ctx, state) => {
        const { width, height } = ctx.size
        const shape = () => Shapes.rect(ctx.size, state)
        Paint.draw(ctx, { ...state, start: 0, end: 1 } as never, shape(), {
            children: () => {
                if (!(width > 0) || !(height > 0)) return
                const c = mapCamera(state, width, height)
                const scene = sceneOf(state, c)
                ctx.inFront(() => {
                    if (scene) ctx.draw(shape().fill(Fills.canvas3D(scene, { maxPixelRatio: 2 })))
                    const paths = routePaths(c, lineOf(state))
                    if (paths && state.routeStroke.length > 0) {
                        const centerBounds: [number, number, number, number] = [-width / 2, -height / 2, width / 2, height / 2]
                        ctx.clip(shape(), () => ctx.draw(new Graphics2D().path({ data: paths, centerBounds }).stroke(state.routeStroke)))
                    }
                })
                ctx.clip(shape(), () => ctx.children())
            },
        })
    },
})

export type GeoMap = NodeOf<typeof GeoMap>
