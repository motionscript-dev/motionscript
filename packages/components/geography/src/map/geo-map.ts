import {
    Fills,
    Graphics2D,
    Paint,
    Shapes,
    Types,
    component2d,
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
    type FinishResolved,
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
import { hostTextFamily } from "@motionscript/sdk/component"

import { hinted } from "../globe/scene"
import { BUILDING_ZOOM } from "./bake"
import { BEHIND, blocks, landforms, mapGround, names } from "./cache"
import { tileKey, toWorld, type WorldPoint } from "./mercator"
import { solidOf } from "./paint"
import { normalizeRoute, routeLine, trimLine, type GeoRoute } from "./route"
import { FRACTION, mapCommands, mapPaints } from "./state"
import { geoTiles } from "./tiles"
import { MAX_TILT, MAX_ZOOM, buildingCover, flightTo, project, placeUnder, mapCamera, groundCover, type MapCamera } from "./camera"
import { daylight, type Daylight } from "./light"
import { drawNames } from "./names"
import { groundAt, groundTileAt, routePaths, mapScene } from "./scene"

const { overlay: _overlay, start: _start, end: _end, ...paintState } = Paint.state
const { overlayTo: _overlayTo, progressTo: _progressTo, ...paintCommands } = Paint.commands

const mapState = {
    ...mapPaints,
    longitude: Types.number(-71.064, { step: 0.01, unit: "°" }),
    latitude: Types.number(42.3555, { min: -85, max: 85, step: 0.01, unit: "°" }),
    /** Doublings of a world 512 px wide: 2 is the globe, 10 a city, 16 a street. */
    zoom: Types.number(15, { min: 0, max: MAX_ZOOM, step: 0.1 }),
    /** The way that is ahead, clockwise from north. */
    bearing: Types.number(0, { step: 1, unit: "°" }),
    /** How far the camera leans from straight above; near the most, the horizon is in sight. */
    tilt: Types.number(70, { min: 0, max: MAX_TILT, step: 1, unit: "°" }),
    /** The time of day, 0 to 24: where the sun stands, the colour of the light and the air, and the lit windows of the night. */
    hour: Types.number(13, { min: 0, max: 24, step: 0.1, unit: "h" }),
    /** How much of that light falls on the map: 0 is the paints as they were picked, a drawn map without sun, shade or night. */
    lighting: Types.number(1, FRACTION),
    /** How round the Earth is seen from afar: 0 keeps the whole world a flat map. */
    globe: Types.number(1, FRACTION),
    /** How thick the air is: 0 sees far, 1 hides all but the near. */
    haze: Types.number(0.35, FRACTION),
    /** How steep the land stands, where there is `terrain`: 1 is as it is, 0 is flat. */
    relief: Types.number(1, { min: 0, max: 3, step: 0.1 }),
    /** Lines between countries and between states. */
    border: Types.fill("#9a8fa6", { types: ["solid"], blend: false }),
    /** The names of places and streets; empty leaves them out. */
    names: Types.fill("#2a3347", { types: ["solid"], blend: false }),
    /** The language names are in where the tiles have it: `en`, `fr`, `ja`. Empty is the one spoken there. */
    language: Types.text("en", { animatable: false }),
    fontFamily: Types.text("", { animatable: false }),
    start: Types.number(0, FRACTION),
    end: Types.number(1, FRACTION),
}

type MapValues = Values<typeof mapState> & { readonly fill: readonly _FillResolved[]; readonly finish?: FinishResolved | null }

// Loading is worked out before the box is laid out: a side that fills its parent is taken to be this long.
const FILLED = 1920

function sizeOf(s: { readonly width: unknown; readonly height: unknown }): Size2D {
    const side = (v: unknown, or: number) => (typeof v === "number" ? v : or)
    return { width: side(s.width, FILLED), height: side(s.height, typeof s.width === "number" ? s.width : 1080) }
}

function hilly(s: MapValues): boolean {
    return s.relief > 0 && geoTiles.has("terrain")
}

/** The world point below the lens. */
function below(c: MapCamera): [number, number] {
    return [c.x + c.eye[0] / c.world, Math.max(0, Math.min(1, c.y + c.eye[2] / c.world))]
}

function cameraOf(s: MapValues, { width, height }: Size2D): MapCamera {
    const c = mapCamera(s, width, height)
    if (!hilly(s)) return c
    return mapCamera(s, width, height, { middle: groundAt(c.zoom, c.x, c.y), eye: groundAt(c.zoom, ...below(c)) })
}

/** The coarse tiles are this many zooms apart. */
const UNDER = 3

function loadMap(loader: Loader, s: MapValues & { readonly width: unknown; readonly height: unknown }): void {
    if (!geoTiles.has("map") && !geoTiles.has("buildings") && !geoTiles.has("terrain")) return
    const { width, height } = sizeOf(s)
    const c = mapCamera(s, width, height)
    const hills = hilly(s)
    const named = solidOf(s.names)[3] > 0
    const family = s.fontFamily || hostTextFamily()
    if (named && family !== "") loader.font(family)
    const form = (key: string) => loader.task(`geo:land:${key}`, landforms.loader(key), BEHIND)
    const ground = (key: string) => [`geo:ground:${key}`, mapGround.loader(key), BEHIND] as const
    const declare = (key: string) => {
        loader.task(...ground(key))
        if (hills) form(key)
        if (named) loader.task(`geo:names:${key}`, names.loader(key), BEHIND)
    }
    const cover = groundCover(c)
    // Coarser and coarser tiles under them all, up to the whole world: however far a view jumps, some of them are in
    // hand, so ground still on its way is blurred and never a hole.
    for (const t of cover) {
        for (let z = Math.floor((t.z - 1) / UNDER) * UNDER; z >= 0; z -= UNDER) {
            const n = 2 ** (t.z - z)
            const key = tileKey(z, Math.floor(t.x / n), Math.floor(t.y / n))
            loader.task(...ground(key))
            if (hills) form(key)
        }
    }
    for (const t of cover) {
        declare(tileKey(t.z, t.x, t.y))
        if (t.fade < 1) declare(tileKey(t.z - 1, Math.floor(t.x / 2), Math.floor(t.y / 2)))
    }
    if (hills) {
        for (const [x, y] of [[c.x, c.y], below(c)]) {
            const t = groundTileAt(c.zoom, x, y)
            form(tileKey(t.z, t.x, t.y))
        }
    }
    for (const t of buildingCover(c, BUILDING_ZOOM)) {
        const key = tileKey(t.z, t.x, t.y)
        loader.task(`geo:blocks:${key}`, blocks.loader(key), BEHIND)
    }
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

function planeOf(c: MapCamera, heightAt: (x: number, y: number) => number): ChildPlane {
    const put = (longitude: number, latitude: number) => {
        const [x, y] = toWorld(longitude, latitude)
        const at = project(c, x, y, heightAt(x, y) * c.climb)
        // On the far side of the globe, or behind the lens: out of the picture.
        return at.seen ? { x: at.x, y: at.y } : { x: at.x + Math.sign(at.x || 1) * c.width * 4, y: at.y }
    }
    return {
        toOffset: put,
        toCoords: (x, y) => {
            let [px, py] = [x, y]
            let at = placeUnder(c, px, py)
            // It lies on its own ground, which may be higher than the middle's.
            for (let i = 0; i < 3; i++) {
                const lands = put(at.longitude, at.latitude)
                px += x - lands.x
                py += y - lands.y
                if (!(Math.abs(px) < c.width * 2) || !(Math.abs(py) < c.height * 2)) break
                at = placeUnder(c, px, py)
            }
            return { x: at.longitude, y: at.latitude }
        },
    }
}

function heightsOf(s: MapValues, c: MapCamera): (x: number, y: number) => number {
    return hilly(s) ? (x, y) => groundAt(c.zoom, x, y) : () => 0
}

/** Names are dark on a light halo by day and the other way round by night. */
function inkOf(s: MapValues, d: Daylight) {
    const mix = (a: readonly number[], b: readonly number[], t: number) => a.map((v, i) => v + (b[i] - v) * t)
    const own = solidOf(s.names)
    const dark = Math.max(0, Math.min(1, (d.night - 0.35) / 0.3))
    const water = solidOf(s.water)
    return {
        ink: mix(own, [0.93, 0.95, 1, own[3]], dark * 0.92),
        halo: mix([1, 1, 1, 0.82 * own[3]], [0.05, 0.07, 0.15, 0.78 * own[3]], dark),
        water: mix(mix(water, own, 0.6), [0.62, 0.74, 0.95, own[3]], dark),
    }
}

/**
 * A map of anywhere, drawn from your own tiles: from above a street map, leaning a city under a sky that runs off into
 * the haze, and from afar the Earth. Its camera flies between them in one move.
 *
 *   <GeoMap longitude={-71.064} latitude={42.3555} zoom={15.4} tilt={74} bearing={35} hour={18} />
 *
 * `fill` is the land. `water`, `park`, `road`, `highway`, `border` and `building` paint the rest, and an empty one is
 * left out. `hour` is the time of day, from the low sun of morning to windows lit at night, and `haze` how far you see;
 * `lighting={0}` leaves the paints exactly as picked. `names` writes the places and streets. `finish` lays the ground and
 * what stands on it on in place of the light of day, without a sky; streets, borders, names and the route stay lines.
 *
 * A child's `x` is its longitude and its `y` its latitude, so a label or a pin stays on its place through every move.
 * `route` runs a line through places and `progressTo` draws it on.
 *
 * The tiles come from `geoTiles.use(…)`, called once before rendering. Give the map a width and a height in px where
 * you can: only the tiles it shows are loaded.
 */
export const GeoMap = component2d({
    key: "geoMap",
    state: { ...paintState, ...Shapes.corners, ...mapState },
    defaults: {
        fill: "#d9d6cb",
        water: "#3f86b5",
        park: "#a3c58c",
        road: "#f7f5f0",
        highway: "#f3cf86",
        building: "#ece7de",
        width: "fill",
        height: "fill",
    },
    load: (loader, state) => loadMap(loader, state),
    commands: {
        ...paintCommands,
        ...mapCommands,
        borderTo: { args: ["border"] },
        namesTo: { args: ["names"] },
        /** Raise the hills (1) or level them (0). */
        reliefTo: { args: ["relief"] },
        /** Let the day go by to another hour. Past 24 it runs into the next day. */
        hourTo: { args: ["hour"] },
        /** Let the air clear (0) or thicken (1). */
        hazeTo: { args: ["haze"] },
        /** Light the map (1) or leave its paints as picked (0). */
        lightingTo: { args: ["lighting"] },
        /** Round the world off into a globe (1) or lay it flat (0). */
        globeTo: { args: ["globe"] },
        /** Fly there as one move: out until both places are near, across, and in. A value left out stays as it is. */
        flyTo: {
            args: {
                longitude: hinted(-71.064),
                latitude: hinted(42.3555),
                zoom: Types.custom<number | undefined>(undefined, { default: 15.5, min: 0, max: MAX_ZOOM, step: 0.1 } as never),
                bearing: hinted(0),
                tilt: hinted(70),
            },
            run: (timeline, s) => {
                const { width, height } = timeline.node.size
                const from = { longitude: s.longitude, latitude: s.latitude, zoom: s.zoom, bearing: s.bearing, tilt: s.tilt }
                return timeline.animate(flightTo(from, timeline.args, Math.max(width, height) || FILLED, MAX_TILT))
            },
        },
    },
    // Its children are placed on it, not measured into it: a side that hugs has nothing to hug.
    measure: () => ({ width: 0, height: 0 }),
    layout: (box, state, children) => {
        const c = cameraOf(state, box)
        const plane = planeOf(c, heightsOf(state, c))
        return children.map((child) => {
            const { width, height } = child.measure({ width: box.width, height: box.height })
            return { x: 0, y: 0, width, height, plane }
        })
    },
    plane: (box, state) => {
        const c = cameraOf(state, box)
        return planeOf(c, heightsOf(state, c))
    },
    render: (ctx, state) => {
        const { width, height } = ctx.size
        const shape = () => Shapes.rect(ctx.size, state)
        // The land is painted in the scene; the box is only its outline, and the sky covers it.
        Paint.draw(ctx, { ...state, fill: [], start: 0, end: 1 } as never, shape(), {
            children: () => {
                if (!(width > 0) || !(height > 0)) return
                const c = cameraOf(state, ctx.size)
                const light = daylight(state.hour, state.latitude, state.lighting)
                const heightAt = heightsOf(state, c)
                ctx.inFront(() => {
                    ctx.draw(shape().fill(Fills.canvas3D(mapScene(state, c, light, ctx.time.total), { maxPixelRatio: 2 })))
                    ctx.clip(shape(), () => {
                        const path = state.routeStroke.length > 0 ? routePaths(c, lineOf(state), heightAt) : ""
                        if (path) ctx.draw(new Graphics2D().path({ data: path, centerBounds: [-width / 2, -height / 2, width / 2, height / 2] }).stroke(state.routeStroke))
                        const style = inkOf(state, light)
                        if (style.ink[3] > 0) ctx.draw(drawNames(c, groundCover(c), { ...style, language: state.language, fontFamily: state.fontFamily }, heightAt, state.building.length > 0 ? state.rise : 0))
                    })
                })
                ctx.clip(shape(), () => ctx.children())
            },
        })
    },
})

export type GeoMap = NodeOf<typeof GeoMap>
