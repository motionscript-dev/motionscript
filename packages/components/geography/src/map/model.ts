import { heightSampler, smoothHeights, type HeightTile } from "./elevation"
import type { Building, BuildingMesh } from "./buildings"
import { toWorld, worldMeters, type TileAddress } from "./mercator"
import { TILE_BORDER, TILE_SIDE, TILE_TEXELS, filled } from "./raster"

/** The ground a 3D map models: its middle, how much of the place it holds, and how big that is in the scene. */
export interface ModelFrame {
    readonly shape: "square" | "circle"
    /** The middle, as a world point. */
    readonly x: number
    readonly y: number
    /** The model's width in worlds, in metres and in scene units. */
    readonly world: number
    readonly meters: number
    readonly width: number
    /** The zoom of its tiles, and those tiles. */
    readonly zoom: number
    readonly tiles: readonly TileAddress[]
    /** Straight cells a tile's ground is cut into. */
    readonly cells: number
}

/** Tiles across a model, at most: enough for sharp streets over a city, few enough to hold. */
const TILES_ACROSS = 9
/** Cells across a model with terrain. */
const CELLS_ACROSS = 512
/** Texels across the picture of its slopes, which light the ground finer than its cells do. */
const SLOPES_ACROSS = 1024
/** Sides of the polygon a round model is cut to. */
const ROUND = 180

export function modelFrame(s: { longitude: number; latitude: number; span: number; width: number; shape: "square" | "circle" }, terrain: boolean): ModelFrame {
    const [x, y] = toWorld(s.longitude, s.latitude)
    const meters = Math.max(0.05, s.span) * 1000
    const world = Math.min(1, meters / worldMeters(s.latitude))
    const zoom = Math.max(0, Math.min(17, Math.floor(Math.log2(TILES_ACROSS / world))))
    const n = 2 ** zoom
    const half = world / 2
    const tiles: TileAddress[] = []
    for (let ty = Math.max(0, Math.floor((y - half) * n)); ty <= Math.min(n - 1, Math.ceil((y + half) * n) - 1); ty++) {
        for (let tx = Math.floor((x - half) * n); tx <= Math.ceil((x + half) * n) - 1; tx++) {
            const tile = { z: zoom, x: tx, y: ty }
            if (s.shape === "square" || reaches(tile, x, y, half)) tiles.push(tile)
        }
    }
    const across = world * n
    const cells = terrain ? 2 ** Math.max(2, Math.min(7, Math.round(Math.log2(CELLS_ACROSS / Math.max(across, 1))))) : 1
    return { shape: s.shape, x, y, world, meters: world * worldMeters(s.latitude), width: s.width, zoom, tiles, cells }
}

function reaches(t: TileAddress, x: number, y: number, radius: number): boolean {
    const n = 2 ** t.z
    const dx = Math.max(t.x / n - x, 0, x - (t.x + 1) / n)
    const dy = Math.max(t.y / n - y, 0, y - (t.y + 1) / n)
    return Math.hypot(dx, dy) < radius
}

/** Where a tile lies in the model: its north-west corner from the middle and its width, in scene units. */
export function placeInModel(f: ModelFrame, t: TileAddress): { x: number; z: number; size: number } {
    const n = 2 ** t.z
    const scale = f.width / f.world
    return { x: (t.x / n - f.x) * scale, z: (t.y / n - f.y) * scale, size: scale / n }
}

/** The zoom of elevation whose samples are about as fine as the picture of the slopes. */
export function heightZoom(f: ModelFrame): number {
    return Math.max(0, Math.min(15, Math.round(Math.log2(SLOPES_ACROSS / 256 / f.world))))
}

/** The elevation tiles a model reads: those its ground lies in, and their neighbours along its edges. */
export function heightTiles(f: ModelFrame): string[] {
    const z = heightZoom(f)
    const n = 2 ** z
    // Slopes read one cell past the edge.
    const half = f.world / 2 + 2 / (2 ** f.zoom * f.cells)
    const keys = new Set<string>()
    for (let y = Math.max(0, Math.floor((f.y - half) * n)); y <= Math.min(n - 1, Math.floor((f.y + half) * n)); y++) {
        for (let x = Math.floor((f.x - half) * n); x <= Math.floor((f.x + half) * n); x++) keys.add(`${z}/${((x % n) + n) % n}/${y}`)
    }
    return [...keys]
}

/** The model's ground: its heights on the corners of its cells, read as they are asked for, and its slopes. */
export class Terrain {
    private readonly sample: ((x: number, y: number) => number) | null
    private readonly step: number
    /** The corner the grid of heights starts at, and its sides. */
    private readonly from: readonly [i: number, j: number]
    private readonly sides: readonly [across: number, down: number]
    private readonly known: Float32Array
    /** The lowest ground, which stands at the model's foot. */
    readonly floor: number

    /** `level` is the sea over a point, whose bed elevation data gives instead of its surface. */
    constructor(private readonly f: ModelFrame, tileAt: ((key: string) => HeightTile | null | undefined) | null, private readonly level: ((x: number, y: number) => boolean) | null = null) {
        this.sample = tileAt && heightSampler(heightZoom(f), tileAt)
        const s = (this.step = 1 / (2 ** f.zoom * f.cells))
        const half = f.world / 2
        const [i0, i1, j0, j1] = [Math.floor((f.x - half) / s), Math.ceil((f.x + half) / s), Math.floor((f.y - half) / s), Math.ceil((f.y + half) / s)]
        // Two beyond each edge: a slope reads its neighbours.
        this.from = [i0 - 2, j0 - 2]
        this.sides = this.sample ? [i1 - i0 + 5, j1 - j0 + 5] : [0, 0]
        this.known = new Float32Array(this.sides[0] * this.sides[1]).fill(NaN)
        let floor = Infinity
        if (this.sample) {
            for (let j = j0; j <= j1; j++) {
                for (let i = i0; i <= i1; i++) if (f.shape === "square" || Math.hypot(i * s - f.x, j * s - f.y) <= half) floor = Math.min(floor, this.raw(i, j))
            }
        }
        this.floor = Number.isFinite(floor) ? floor : 0
    }

    private read(i: number, j: number): number {
        const [x, y] = [i * this.step, j * this.step]
        const h = this.sample!(x, y)
        return h < 0 && this.level?.(x, y) ? 0 : h
    }

    private raw(i: number, j: number): number {
        if (!this.sample) return 0
        const [c, r] = [i - this.from[0], j - this.from[1]]
        if (c < 0 || r < 0 || c >= this.sides[0] || r >= this.sides[1]) return this.read(i, j)
        const at = r * this.sides[0] + c
        if (Number.isNaN(this.known[at])) this.known[at] = this.read(i, j)
        return this.known[at]
    }

    /**
     * The way the ground faces across the whole model, east then south, as a texture's pixels; `null` where it is flat.
     * Roots of the slopes, so a plain's few parts in a thousand are not lost in 8 bits.
     */
    slopes(): { pixels: Uint8Array; side: number } | null {
        if (!this.sample) return null
        const side = SLOPES_ACROSS
        const { x, y, world, meters } = this.f
        const heights = smoothHeights(this.sample, x - world / 2, y - world / 2, world / side, side)
        const steep = side / (2 * meters)
        const pixels = new Uint8Array(side * side * 4).fill(255)
        for (let j = 0; j < side; j++) {
            for (let i = 0; i < side; i++) {
                const at = (j + 1) * (side + 2) + i + 1
                const nx = (heights[at - 1] - heights[at + 1]) * steep
                const nz = (heights[at - side - 2] - heights[at + side + 2]) * steep
                const l = Math.hypot(nx, 1, nz)
                const out = (j * side + i) * 4
                pixels[out] = 128 + Math.round(Math.sign(nx) * Math.sqrt(Math.abs(nx) / l) * 127)
                pixels[out + 1] = 128 + Math.round(Math.sign(nz) * Math.sqrt(Math.abs(nz) / l) * 127)
            }
        }
        return { pixels, side }
    }

    /** Metres over the floor at a corner. */
    corner(i: number, j: number): number {
        return this.raw(i, j) - this.floor
    }

    /** Metres over the floor at a world point, on the ground as it is drawn. */
    at(x: number, y: number): number {
        const px = x / this.step
        const py = y / this.step
        const i = Math.floor(px)
        const j = Math.floor(py)
        const fx = px - i
        const fy = py - j
        // Each cell is two triangles, split from its north-west corner to its south-east.
        const a = this.corner(i, j)
        const d = this.corner(i + 1, j + 1)
        if (fx >= fy) {
            const b = this.corner(i + 1, j)
            return a + (b - a) * fx + (d - b) * fy
        }
        const c = this.corner(i, j + 1)
        return a + (d - c) * fx + (c - a) * fy
    }
}

export interface GroundMesh {
    readonly position: Float32Array
    readonly normal: Float32Array
    readonly uv: Float32Array
    readonly index: Uint32Array
}

export interface WallMesh {
    readonly position: Float32Array
    readonly normal: Float32Array
    readonly color: Float32Array
    readonly index: Uint32Array
}

type Point = [x: number, z: number]
/** The side of a line a model keeps: `nx * x + nz * z <= d`. */
type Edge = readonly [nx: number, nz: number, d: number]

const edgesOf = new WeakMap<ModelFrame, readonly Edge[]>()

function edges(f: ModelFrame): readonly Edge[] {
    let list = edgesOf.get(f)
    if (!list) {
        const half = f.width / 2
        list = f.shape === "square"
            ? [[1, 0, half], [-1, 0, half], [0, 1, half], [0, -1, half]]
            : Array.from({ length: ROUND }, (_, i): Edge => [Math.cos((i / ROUND) * 2 * Math.PI), Math.sin((i / ROUND) * 2 * Math.PI), half * Math.cos(Math.PI / ROUND)])
        edgesOf.set(f, list)
    }
    return list
}

/** Whether a point of the model's plane, in scene units from its middle, is on it. */
export function onModel(f: ModelFrame, x: number, z: number): boolean {
    const half = f.width / 2
    return f.shape === "square" ? Math.abs(x) <= half && Math.abs(z) <= half : Math.hypot(x, z) <= half
}

/** A convex outline cut by the model's edge, and which of its sides now run along that edge. */
function cut(polygon: Point[], along: readonly Edge[]): { polygon: Point[]; rim: [Point, Point, Edge][] } {
    let points = polygon
    const cutBy: Edge[] = []
    for (const edge of along) {
        const [nx, nz, d] = edge
        const side = points.map(([x, z]) => nx * x + nz * z - d)
        if (side.every((s) => s <= 1e-9)) continue
        cutBy.push(edge)
        const next: Point[] = []
        for (let i = 0; i < points.length; i++) {
            const j = (i + 1) % points.length
            const [p, q, a, b] = [points[i], points[j], side[i], side[j]]
            if (a <= 0) next.push(p)
            if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
                const t = a / (a - b)
                next.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])
            }
        }
        points = next
        if (points.length < 3) return { polygon: [], rim: [] }
    }
    const rim: [Point, Point, Edge][] = []
    const tiny = 1e-7 * Math.max(1, Math.abs(along[0]?.[2] ?? 1))
    for (const edge of cutBy) {
        for (let i = 0; i < points.length; i++) {
            const p = points[i]
            const q = points[(i + 1) % points.length]
            const off = ([x, z]: Point) => Math.abs(edge[0] * x + edge[1] * z - edge[2])
            if (off(p) < tiny && off(q) < tiny && Math.hypot(p[0] - q[0], p[1] - q[1]) > tiny) rim.push([p, q, edge])
        }
    }
    return { polygon: points, rim }
}

/** One tile's ground and the stretch of the model's cut side it ends in, `depth` scene units deep. */
export function groundMesh(f: ModelFrame, terrain: Terrain, t: TileAddress, depth: number): { ground: GroundMesh; wall: WallMesh | null } {
    const { x: ox, z: oz, size } = placeInModel(f, t)
    const { cells } = f
    const step = size / cells
    const meter = f.width / f.meters
    const position: number[] = []
    const normal: number[] = []
    const uv: number[] = []
    const index: number[] = []
    const walls = { position: [] as number[], normal: [] as number[], color: [] as number[], index: [] as number[] }
    const i0 = t.x * cells
    const j0 = t.y * cells
    const worldStep = 1 / (2 ** f.zoom * cells)
    const slope = meter / (2 * step)
    const normalAt = (i: number, j: number): [number, number, number] => {
        const nx = (terrain.corner(i - 1, j) - terrain.corner(i + 1, j)) * slope
        const nz = (terrain.corner(i, j - 1) - terrain.corner(i, j + 1)) * slope
        const l = Math.hypot(nx, 1, nz)
        return [nx / l, 1 / l, nz / l]
    }
    const put = (x: number, y: number, z: number, n: readonly [number, number, number]) => {
        position.push(x, y, z)
        normal.push(...n)
        uv.push((x - ox) / size, (z - oz) / size)
        return position.length / 3 - 1
    }
    const grid = new Int32Array((cells + 1) ** 2).fill(-1)
    const corner = (i: number, j: number) => {
        const at = j * (cells + 1) + i
        if (grid[at] < 0) grid[at] = put(ox + i * step, terrain.corner(i0 + i, j0 + j) * meter, oz + j * step, normalAt(i0 + i, j0 + j))
        return grid[at]
    }
    const heightOf = ([x, z]: Point) => terrain.at((i0 + (x - ox) / step) * worldStep, (j0 + (z - oz) / step) * worldStep) * meter
    const along = edges(f)
    for (let j = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++) {
            const x0 = ox + i * step, x1 = x0 + step, z0 = oz + j * step, z1 = z0 + step
            const near = along.filter(([nx, nz, d]) => nx * (nx > 0 ? x1 : x0) + nz * (nz > 0 ? z1 : z0) > d + 1e-9)
            if (near.length === 0) {
                const [a, b, c, d] = [corner(i, j), corner(i + 1, j), corner(i, j + 1), corner(i + 1, j + 1)]
                index.push(a, d, b, a, c, d)
                continue
            }
            // The cell's own two triangles, cut one by one, so its height is the same on both sides of every cut.
            const halves: Point[][] = [[[x0, z0], [x1, z1], [x1, z0]], [[x0, z0], [x0, z1], [x1, z1]]]
            const n = normalAt(i0 + i, j0 + j)
            for (const half of halves) {
                const { polygon, rim } = cut(half, near)
                if (polygon.length < 3) continue
                const first = polygon.map((p) => put(p[0], heightOf(p), p[1], n))[0]
                for (let k = 1; k + 1 < polygon.length; k++) index.push(first, first + k, first + k + 1)
                for (const [p, q, [nx, nz]] of rim) {
                    const at = walls.position.length / 3
                    for (const [point, top] of [[p, 1], [q, 1], [q, 0], [p, 0]] as const) {
                        walls.position.push(point[0], top ? heightOf(point) : -depth, point[1])
                        walls.normal.push(nx, 0, nz)
                        walls.color.push(top, 0, 0)
                    }
                    // Seen from outside, `p` is on the left: the ground's outline turns against the clock from above.
                    walls.index.push(at, at + 2, at + 1, at, at + 3, at + 2)
                }
            }
        }
    }
    return {
        ground: { position: new Float32Array(position), normal: new Float32Array(normal), uv: new Float32Array(uv), index: new Uint32Array(index) },
        wall: depth > 0 && walls.index.length > 0
            ? { position: new Float32Array(walls.position), normal: new Float32Array(walls.normal), color: new Float32Array(walls.color), index: new Uint32Array(walls.index) }
            : null,
    }
}

/** What a building's shader needs beside its shape: the ground it stands on, its height and its seed, a corner each. */
export function buildingColors(mesh: BuildingMesh, ground: ((b: Building) => number) | null): Float32Array {
    const out = new Float32Array((mesh.position.length / 3) * 3)
    for (const b of mesh.buildings) {
        const g = ground ? ground(b) : 0
        for (let i = b.corners[0]; i < b.corners[1]; i++) {
            out[i * 3] = g
            out[i * 3 + 1] = b.height
            out[i * 3 + 2] = b.seed
        }
    }
    return out
}

/** The triangles of the buildings that stand wholly on the model, or the mesh's own when they all do. */
export function buildingsOnModel(f: ModelFrame, t: TileAddress, mesh: BuildingMesh): Uint32Array {
    const { x: ox, z: oz, size } = placeInModel(f, t)
    // Data runs a little past its tile.
    const margin = size * 0.05
    const whole = [[ox - margin, oz - margin], [ox + size + margin, oz - margin], [ox - margin, oz + size + margin], [ox + size + margin, oz + size + margin]]
    if (whole.every(([x, z]) => onModel(f, x, z))) return mesh.index
    const kept: number[] = []
    for (const b of mesh.buildings) {
        let on = true
        for (let i = 0; on && i < b.outline.length; i += 2) on = onModel(f, ox + b.outline[i] * size, oz + b.outline[i + 1] * size)
        if (on) for (let i = b.triangles[0]; i < b.triangles[1]; i++) kept.push(mesh.index[i])
    }
    return new Uint32Array(kept)
}

export interface TreeMesh {
    readonly position: Float32Array
    readonly uv: Float32Array
    readonly color: Float32Array
    readonly index: Uint32Array
}

/** Metres between the trees of a wood. */
const TREE_STEP = 15
export const MOST_TREES = 12000

function noise(i: number, j: number, k: number): number {
    const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453
    return s - Math.floor(s)
}

/** Where trees stand on one tile, in fractions of it: over its parks, off its roads, water and buildings. */
export function treeSpots(paint: ArrayLike<number>, mesh: BuildingMesh | null, t: TileAddress, meters: number): [x: number, z: number, seed: number][] {
    const across = Math.floor(meters / TREE_STEP)
    if (across < 1 || paint.length < TILE_SIDE * TILE_SIDE * 4) return []
    const built = mesh && filled(mesh.buildings.map((b) => b.outline).map((ring) => ring.map((v) => v * TILE_TEXELS)), TILE_TEXELS, TILE_TEXELS)
    const out: [number, number, number][] = []
    for (let j = 0; j < across; j++) {
        for (let i = 0; i < across; i++) {
            const seed = noise(t.x * across + i, t.y * across + j, 0)
            // Clearings and lawns: woods are thick in places and open in others.
            if (seed > 0.5) continue
            const x = (i + 0.15 + 0.7 * noise(i, j, t.x + 1)) / across
            const z = (j + 0.15 + 0.7 * noise(i, j, t.y + 2)) / across
            const [px, pz] = [Math.floor(x * TILE_TEXELS), Math.floor(z * TILE_TEXELS)]
            const at = ((pz + TILE_BORDER) * TILE_SIDE + px + TILE_BORDER) * 4
            if (paint[at + 1] < 160 || paint[at] > 90 || paint[at + 2] > 90 || paint[at + 3] > 90) continue
            if (built && built[pz * TILE_TEXELS + px]) continue
            out.push([x, z, seed * 2])
        }
    }
    return out
}

/** Round crowns, `spots` in scene units with their ground. */
export function treeMesh(spots: readonly { x: number; z: number; ground: number; seed: number }[], meter: number): TreeMesh {
    const SIDES = 6
    const corners = SIDES * 2 + 2
    const triangles = SIDES * 4
    const position = new Float32Array(spots.length * corners * 3)
    const uv = new Float32Array(spots.length * corners * 2)
    const color = new Float32Array(spots.length * corners * 3)
    const index = new Uint32Array(spots.length * triangles * 3)
    let v = 0
    let t = 0
    for (const { x, z, ground, seed } of spots) {
        const from = v
        const tall = (7 + seed * 6) * meter
        const wide = tall * (0.36 + 0.1 * noise(seed, 3, 1))
        const put = (px: number, up: number, pz: number) => {
            position.set([x + px, up * tall, z + pz], v * 3)
            uv.set([x, z], v * 2)
            color.set([ground, up, seed], v * 3)
            v++
        }
        put(0, 0.08, 0)
        for (const [up, r] of [[0.38, 1], [0.72, 0.78]]) {
            for (let i = 0; i < SIDES; i++) {
                const a = ((i + seed) / SIDES) * 2 * Math.PI
                put(Math.cos(a) * wide * r, up, Math.sin(a) * wide * r)
            }
        }
        put(0, 1, 0)
        for (let i = 0; i < SIDES; i++) {
            const [a, b] = [from + 1 + i, from + 1 + ((i + 1) % SIDES)]
            const [c, d] = [a + SIDES, b + SIDES]
            index.set([from, a, b, a, c, b, b, c, d, c, from + corners - 1, d], t)
            t += 12
        }
    }
    return { position, uv, color, index }
}
