import {
    Geo,
    Graphics2D,
    Graphics3D,
    Paint3D,
    Tex,
    Types,
    component3d,
    finishUniforms,
    themeColor,
    type ChildSpace3D,
    type FillType,
    type Loader,
    type NodeOf,
    type SurfaceTexture3D,
    type Values,
    // Named so this component's emitted type reaches the 3D node surface it builds on through the sdk, not core.
    type Fill as _Fill,
    type FillResolved,
    type Finish as _Finish,
    type FinishResolved as _FinishResolved,
    type Node3D as _Node3D,
    type Node3DProps as _Node3DProps,
    type Stroke as _Stroke,
    type StrokeResolved as _StrokeResolved,
} from "@motionscript/sdk"

import { geoChoice } from "../border/drawing"
import { globeBars } from "../globe/lines"
import type { BuildingMesh } from "./buildings"
import { BEHIND, BUILDING_ZOOM, LEVEL, NOTHING, buildings, heights, modelGround, seaAt } from "./cache"
import { tileKey, toWorld, worldMeters, type TileAddress, type WorldPoint } from "./mercator"
import {
    MOST_TREES,
    Terrain,
    buildingColors,
    buildingsOnModel,
    groundMesh,
    heightTiles,
    modelFrame,
    onModel,
    placeInModel,
    treeMesh,
    treeSpots,
    type ModelFrame,
} from "./model"
import { rampOf, solidOf } from "./paint"
import { normalizeRoute, routeLine, trimLine, type GeoRoute } from "./route"
import { mapPrograms, mapSurface } from "./shaders"
import { FRACTION, mapCommands, mapPaints, marksOf } from "./state"
import { geoTiles } from "./tiles"

const SOLID = { types: ["solid"] as FillType[], blend: false } as const

const modelState = {
    ...mapPaints,
    longitude: Types.number(-71.064, { step: 0.01, unit: "°", animatable: false }),
    latitude: Types.number(42.3555, { min: -85, max: 85, step: 0.01, unit: "°", animatable: false }),
    /** How much of the place it models, side to side. */
    span: Types.number(8, { min: 0.1, step: 0.5, unit: "km", animatable: false }),
    /** How wide the model is, in scene units. */
    width: Types.number(10, { min: 0.1, step: 0.5, animatable: false }),
    shape: geoChoice(["square", "circle"], "square"),
    /** How tall the ground stands: 0 flat, 1 as it is, more for drama. Read from `terrain` tiles. */
    relief: Types.number(1, { min: 0, max: 4, step: 0.1 }),
    /** Trees over the parks and woods, near the middle first. */
    trees: Types.fill([], SOLID),
    /** The model's cut sides, for a slab on a table; empty for a map that fills the picture. */
    base: Types.fill([], SOLID),
    /** What the ground, buildings, trees and cut sides are laid on in, in place of soft light. A land that is a picture keeps it. */
    finish: Types.finish,
    start: Types.number(0, FRACTION),
    end: Types.number(1, FRACTION),
}

type DataTexture = ReturnType<typeof Tex.data>
type ModelValues = Values<typeof modelState> & { readonly fill: readonly FillResolved[] }

/** The deepest model, in kilometres across, that buildings are read for: beyond it they are too small to see and too many to hold. */
const BUILT = 40
/** How far below its lowest ground a slab's foot lies, of its width. */
const DEPTH = 0.03
/** A route floats this much of the model's width above the ground, clear of it at any slant. */
const FLOAT = 0.0012

interface Piece {
    readonly ground: ReturnType<typeof Geo.buffer>
    readonly wall: ReturnType<typeof Geo.buffer> | null
}

interface Block {
    readonly mesh: BuildingMesh
    readonly geometry: ReturnType<typeof Geo.buffer>
    readonly tile: TileAddress
    /** The ground's rise under them, in the mesh's units. */
    readonly climb: number
}

/** What a model is built from its tiles, kept while the tiles it was built from are the ones here. */
interface Kept {
    frame: { key: string; frame: ModelFrame } | null
    terrain: { frame: ModelFrame; heights: readonly unknown[]; terrain: Terrain } | null
    pieces: { terrain: Terrain; depth: number; list: { tile: TileAddress; piece: Piece }[]; slopes: DataTexture } | null
    blocks: { terrain: Terrain; list: Map<string, Block | null>; tallest: number } | null
    trees: { terrain: Terrain; from: readonly unknown[]; geometry: ReturnType<typeof Geo.buffer> | null } | null
    land: { key: string; texture: SurfaceTexture3D } | null
    route: { places: GeoRoute; line: WorldPoint[] } | null
}

const kept = new WeakMap<object, Kept>()

function keptBy(s: object): Kept {
    let own = kept.get(s)
    if (!own) kept.set(s, (own = { frame: null, terrain: null, pieces: null, blocks: null, trees: null, land: null, route: null }))
    return own
}

function frameOf(s: ModelValues, own: Kept): ModelFrame {
    const terrain = geoTiles.has("terrain")
    const key = `${s.longitude}|${s.latitude}|${s.span}|${s.width}|${s.shape}|${terrain}`
    if (own.frame?.key !== key) own.frame = { key, frame: modelFrame(s, terrain) }
    return own.frame.frame
}

/** The tiles of buildings a model stands on. */
function blockTiles(s: ModelValues, f: ModelFrame): TileAddress[] {
    if (s.span > BUILT || s.building.length === 0 || !geoTiles.has("buildings")) return []
    return f.zoom === BUILDING_ZOOM ? [...f.tiles] : tilesAt(f, BUILDING_ZOOM)
}

function tilesAt(f: ModelFrame, z: number): TileAddress[] {
    const n = 2 ** z
    const half = f.world / 2
    const out: TileAddress[] = []
    for (let y = Math.max(0, Math.floor((f.y - half) * n)); y <= Math.min(n - 1, Math.ceil((f.y + half) * n) - 1); y++) {
        for (let x = Math.floor((f.x - half) * n); x <= Math.ceil((f.x + half) * n) - 1; x++) out.push({ z, x, y })
    }
    return out
}

function loadModel(loader: Loader, s: ModelValues): void {
    const f = frameOf(s, keptBy(s))
    if (geoTiles.has("map")) {
        for (const t of f.tiles) {
            const key = tileKey(t.z, t.x, t.y)
            loader.task(`geo:model:${key}`, modelGround.loader(key), BEHIND)
        }
    }
    for (const t of blockTiles(s, f)) {
        const key = tileKey(t.z, t.x, t.y)
        loader.task(`geo:buildings:${key}`, buildings.loader(key), BEHIND)
    }
    if (geoTiles.has("terrain")) for (const key of heightTiles(f)) loader.task(`geo:terrain:${key}`, heights.loader(key), BEHIND)
}

const FLAT = new WeakMap<ModelFrame, Terrain>()

function same(a: readonly unknown[], b: readonly unknown[]): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i])
}

/** The ground's heights once every tile of them is here, or `null` until then. */
function terrainOf(f: ModelFrame, own: Kept): Terrain | null {
    if (!geoTiles.has("terrain")) {
        let flat = FLAT.get(f)
        if (!flat) FLAT.set(f, (flat = new Terrain(f, null)))
        return flat
    }
    const keys = heightTiles(f)
    const tiles: unknown[] = keys.map((key) => heights.peek(key))
    if (tiles.includes(undefined)) return null
    // The sea lies on the bed that elevation gives: its outline comes with the map.
    const seas = f.tiles.map((t) => modelGround.peek(tileKey(t.z, t.x, t.y)))
    if (geoTiles.has("map") && seas.includes(undefined)) return null
    const from = [...tiles, ...seas]
    if (own.terrain?.frame !== f || !same(own.terrain.heights, from)) {
        own.terrain = { frame: f, heights: from, terrain: new Terrain(f, (key) => heights.peek(key), (x, y) => seaAt(f.zoom, x, y)) }
    }
    return own.terrain.terrain
}

function slopesOf(terrain: Terrain): DataTexture {
    const slopes = terrain.slopes()
    return slopes ? Tex.data(slopes.pixels, slopes.side, slopes.side, { colorSpace: "linear" }) : LEVEL
}

function piecesOf(f: ModelFrame, terrain: Terrain, depth: number, own: Kept): NonNullable<Kept["pieces"]> {
    if (own.pieces?.terrain !== terrain || own.pieces.depth !== depth) {
        const list = f.tiles.flatMap((tile) => {
            const { ground, wall } = groundMesh(f, terrain, tile, depth)
            if (ground.index.length === 0) return []
            return [{ tile, piece: { ground: Geo.buffer({ ...ground, staticData: true }), wall: wall && Geo.buffer({ ...wall, staticData: true }) } }]
        })
        const slopes = own.pieces?.terrain === terrain ? own.pieces.slopes : slopesOf(terrain)
        own.pieces = { terrain, depth, list, slopes }
    }
    return own.pieces
}

function blocksOf(s: ModelValues, f: ModelFrame, terrain: Terrain, own: Kept): { list: Block[]; tallest: number } {
    if (own.blocks?.terrain !== terrain) own.blocks = { terrain, list: new Map(), tallest: 0 }
    const { list } = own.blocks
    for (const t of blockTiles(s, f)) {
        const key = tileKey(t.z, t.x, t.y)
        const mesh = buildings.peek(key)
        if (!mesh || list.get(key)?.mesh === mesh) continue
        const index = buildingsOnModel(f, t, mesh)
        if (index.length === 0) continue
        const n = 2 ** t.z
        const meters = f.meters / (f.world * n)
        let climb = 0
        const ground = (b: BuildingMesh["buildings"][number]): number => {
            // It stands on the lowest ground around it, dug into a slope rather than hanging off one.
            let low = Infinity
            for (let i = 0; i < b.outline.length; i += 2) low = Math.min(low, terrain.at((t.x + b.outline[i]) / n, (t.y + b.outline[i + 1]) / n))
            climb = Math.max(climb, low / meters)
            return low / meters
        }
        const { position, normal, centre: uv } = mesh
        const color = buildingColors(mesh, geoTiles.has("terrain") ? ground : null)
        list.set(key, { mesh, tile: t, climb, geometry: Geo.buffer({ position, normal, uv, color, index, staticData: true }) })
        own.blocks.tallest = Math.max(own.blocks.tallest, mesh.tallest)
    }
    return { list: [...list.values()].filter((b): b is Block => b !== null), tallest: own.blocks.tallest }
}

function treesOf(f: ModelFrame, terrain: Terrain, own: Kept): ReturnType<typeof Geo.buffer> | null {
    const tiles = f.tiles.map((t) => ({ t, ground: modelGround.peek(tileKey(t.z, t.x, t.y)) }))
    // Trees are a few metres tall: over a county they are neither seen nor counted.
    if (f.meters > BUILT * 1000 || tiles.some(({ ground }) => ground === undefined)) return null
    const built = tiles.map(({ t }) => (t.z === BUILDING_ZOOM ? buildings.peek(tileKey(t.z, t.x, t.y)) : null))
    const from = [...tiles.map(({ ground }) => ground), ...built]
    if (own.trees?.terrain === terrain && same(own.trees.from, from)) return own.trees.geometry
    const meters = f.meters / (f.world * 2 ** f.zoom)
    const scale = f.world / f.width
    const spots = tiles.flatMap(({ t, ground }, i) => {
        if (!ground) return []
        const place = placeInModel(f, t)
        return treeSpots(ground.paint.data, built[i] ?? null, t, meters).flatMap(([u, v, seed]) => {
            const [x, z] = [place.x + u * place.size, place.z + v * place.size]
            return onModel(f, x, z) ? [{ x, z, seed, from: Math.hypot(x, z) }] : []
        })
    })
    spots.sort((a, b) => a.from - b.from)
    const meter = f.width / f.meters
    const mesh = spots.length === 0 ? null : treeMesh(
        spots.slice(0, MOST_TREES).map(({ x, z, seed }) => ({ x, z, seed, ground: terrain.at(f.x + x * scale, f.y + z * scale) * meter })),
        meter,
    )
    own.trees = { terrain, from, geometry: mesh && Geo.buffer({ ...mesh, staticData: true }) }
    return own.trees.geometry
}

const LAND = 2048

/** A land fill that is more than a colour, painted across the whole model: a satellite picture, a gradient, a pattern. */
function landOf(fill: readonly FillResolved[], own: Kept): SurfaceTexture3D | null {
    if (fill.every((layer) => layer.type === "solid")) return null
    const key = JSON.stringify(fill)
    if (own.land?.key !== key) {
        const source = new Graphics2D().rect({ width: LAND, height: LAND }).fill(fill as FillResolved[])
        own.land = { key, texture: Tex.surface(source, { width: LAND, height: LAND, colorSpace: "srgb", flipY: false }) }
    }
    return own.land.texture
}

function drawModel(g3: Graphics3D, s: ModelValues): void {
    const own = keptBy(s)
    const f = frameOf(s, own)
    const terrain = terrainOf(f, own)
    if (!terrain) return
    const meter = f.width / f.meters
    // The wave ends at the model's corners, or its rim.
    const far = (f.width / 2) * (f.shape === "square" ? Math.SQRT2 : 1)
    const base = solidOf(s.base)
    const depth = base[3] > 0 ? f.width * DEPTH : 0
    const { relief, rise } = s
    // `vertex` lifts the ground past the heights it was built at.
    const lift = Math.max(0, relief - 1)

    const land = landOf(s.fill, own)
    const ground = {
        land: solidOf(s.fill),
        water: solidOf(s.water),
        park: solidOf(s.park),
        road: solidOf(s.road),
        highway: solidOf(s.highway),
        relief,
        meter,
        span: f.width,
        painted: land ? 1 : 0,
    }
    const programs = mapPrograms(s.finish)
    const surface = s.finish ? { toneMapped: false } : {}
    const fx = s.finish ? finishUniforms(s.finish) : {}
    const drawn = s.finish && !land ? { program: programs.modelGround, uniforms: { ...ground, ...fx }, surface } : { program: mapPrograms(null).modelGround, uniforms: ground, surface: {} }
    const { list: pieces, slopes } = piecesOf(f, terrain, depth, own)
    for (const { tile, piece } of pieces) {
        const paint = modelGround.peek(tileKey(tile.z, tile.x, tile.y))?.paint ?? NOTHING
        g3.mesh(piece.ground, mapSurface(drawn.program, { ...drawn.surface, uniforms: drawn.uniforms, textures: { paint, slopes, land: land ?? NOTHING }, reach: lift * f.width * 0.2 }))
        if (piece.wall) g3.mesh(piece.wall, mapSurface(programs.modelBase, { ...surface, uniforms: { base, relief, ...fx }, reach: lift * f.width * 0.2 }))
    }

    const { list, tallest } = blocksOf(s, f, terrain, own)
    const highlight = solidOf(s.highlightFill)
    const ramp = rampOf(s.building)
    for (const { tile, geometry, climb, mesh } of list) {
        const { x, z, size } = placeInModel(f, tile)
        const meters = f.meters / (f.world * 2 ** tile.z)
        g3.mesh(
            geometry,
            mapSurface(programs.modelBuildings, {
                ...surface,
                uniforms: { ...fx, wave: [-x / size, -z / size, size / far, 0], highlight, marks: marksOf(s.highlight, tile), rise, relief, tallest: Math.max(tallest, 30), meters, meter },
                textures: { ramp },
                reach: climb * Math.max(1, relief) + (mesh.tallest / meters) * 0.2,
            }),
            { position: [x, 0, z], scale: size },
        )
    }

    const tree = solidOf(s.trees)
    const trees = tree[3] > 0 ? treesOf(f, terrain, own) : null
    if (trees) {
        g3.mesh(trees, mapSurface(programs.modelTrees, { ...surface, uniforms: { wave: [0, 0, 1 / far, 0], tree, rise, relief, meter, ...fx }, reach: f.width * 0.2 * Math.max(1, relief), faces: "both" }))
    }
    drawRoute(g3, s, f, terrain, own)
}

function drawRoute(g3: Graphics3D, s: ModelValues, f: ModelFrame, terrain: Terrain, own: Kept): void {
    if (own.route?.places !== s.route) own.route = { places: s.route, line: routeLine(normalizeRoute(s.route)) }
    const line = trimLine(own.route.line, s.start, s.end)
    if (line.length < 2) return
    const scale = f.width / f.world
    const meter = f.width / f.meters
    const step = f.width / 200
    const shift = Math.round(line[0][0] - f.x)
    s.routeStroke.forEach((layer) => {
        const over = f.width * FLOAT + (layer.weight * Paint3D.STROKE_UNIT) / 2
        const segments: Paint3D.Segment3D[] = []
        for (let i = 1; i < line.length; i++) {
            const [a, b] = [line[i - 1], line[i]].map(([x, y]) => [(x - shift - f.x) * scale, (y - f.y) * scale] as const)
            const parts = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
            const at = (t: number): [number, number, number] | null => {
                const [x, z] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
                return onModel(f, x, z) ? [x, terrain.at(f.x + x / scale, f.y + z / scale) * meter * s.relief + over, z] : null
            }
            for (let k = 0; k < parts; k++) {
                const [p, q] = [at(k / parts), at((k + 1) / parts)]
                if (p && q) segments.push([p, q])
            }
        }
        const drawn = globeBars(layer, segments, Paint3D.STROKE_UNIT)
        if (drawn) g3.instances(Paint3D.BAR, drawn.material, drawn.bars, { transform: { shadow: false } })
    })
}

/** Where a place is on the model: `up` metres over its ground. */
function spaceOf(s: ModelValues): ChildSpace3D {
    const own = keptBy(s)
    const f = frameOf(s, own)
    const scale = f.width / f.world
    return {
        toLocal: (longitude, up, latitude) => {
            const [x, y] = toWorld(longitude, latitude)
            const east = x - f.x - Math.round(x - f.x)
            const [px, pz] = [east * scale, (y - f.y) * scale]
            const ground = onModel(f, px, pz) ? (terrainOf(f, own)?.at(f.x + east, y) ?? 0) : 0
            return { x: px, y: (ground * s.relief + up) * (scale / worldMeters(s.latitude)), z: pz }
        },
    }
}

/**
 * A model of a real place in a 3D scene: its terrain, water, parks and streets, and every building at its height,
 * lit and shadowed with the rest of the scene.
 *
 *   <GeoMap3d longitude={-71.064} latitude={42.3555} span={8} width={10} trees="#a5bd86" />
 *
 * `span` is how many kilometres it holds and `width` how wide that is in the scene. The model sits on y = 0 at its
 * lowest ground, north to -z, east to +x. `riseTo` raises the buildings in a wave from the middle and `reliefTo` the
 * mountains; the camera is the scene's own. `fill` is the land, and may be a satellite picture of the same square.
 *
 * A child's `x` is its longitude, its `z` its latitude and its `y` metres over the ground there. The tiles come from
 * `geoTiles.use(…)`, called once before rendering.
 */
export const GeoMap3d = component3d({
    key: "geoMap3d",
    state: { fill: Paint3D.state.fill, ...modelState },
    defaults: { fill: "#f1e7db", building: { type: "linear-gradient", colors: ["#f8f1e7", "#f4ddcc", "#dcd8ea"] } as never, routeStroke: { weight: 40, fill: themeColor("accent", "#e4572e") } },
    load: (loader, state) => loadModel(loader, state),
    commands: {
        fillTo: Paint3D.commands.fillTo,
        ...mapCommands,
        treesTo: { args: ["trees"] },
        baseTo: { args: ["base"] },
        /** Raise the ground to its true heights (1), past them, or lay it flat (0). */
        reliefTo: { args: ["relief"] },
    },
    space: (state) => spaceOf(state),
    render: (ctx, s) => {
        const g3 = new Graphics3D()
        if (ctx.declaring) g3.box({ width: s.width, height: s.width * 0.05, depth: s.width, position: [0, s.width * 0.025, 0] })
        else drawModel(g3, s)
        ctx.draw(g3)
    },
})

export type GeoMap3d = NodeOf<typeof GeoMap3d>
