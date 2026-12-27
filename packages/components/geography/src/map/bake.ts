import { buildingColors, buildingMesh, outlinesOf, type BuildingMesh, type Outlines } from "./buildings"
import { STOREYS } from "./camera"
import { decodeHeights, heightSampler, smoothHeights, softened, type HeightTile } from "./elevation"
import { footprints, mapFeatures, type Footprint, type MapFeatures, type NameKind, type RoadKind } from "./features"
import { tileKey, toLatitude, worldMeters } from "./mercator"
import { inTurn } from "./queue"
import { bakeGround, filled, mapWidths, type TileWindow } from "./raster"
import { Shelf, clearShelves, type Need } from "./shelf"
import { tileReader, type GeoTileKind } from "./tiles"
import { treeMesh, treeSpots } from "./trees"

/**
 * Makes everything a map draws of its tiles, as plain arrays: nothing here may import the engine, so it runs in a
 * worker as it does beside the map (`pool.ts`).
 */

/** Features of the data tiles, which several pictures may be cut from. */
export const mapData = new Shelf<{ features: MapFeatures; z: number }>("map", 48, async (z, x, y) => {
    const found = await tileReader().resolve("map", z, x, y)
    return found && (await inTurn(tileKey(z, x, y), () => ({ features: mapFeatures(found.bytes), z: found.z })))
})

/** The deepest tile that answers for `z/x/y`, and the part of it that one covers. */
export async function covering(z: number, x: number, y: number, need: Need): Promise<{ features: MapFeatures; window: TileWindow } | null> {
    // Below the data's own zooms a tile is cut from the one above it, which its neighbours share; so is one the data leaves out.
    for (let at = Math.min(z, await deepest("map")); at >= 0; at--) {
        const step = 2 ** (z - at)
        const data = await need(mapData, `${at}/${Math.floor(x / step)}/${Math.floor(y / step)}`)
        if (!data) continue
        const up = 2 ** (z - data.z)
        return { features: data.features, window: { x: (x % up) / up, y: (y % up) / up, size: 1 / up } }
    }
    return null
}

const zooms = new Map<GeoTileKind, { generation: number; zoom: Promise<number> }>()

export function deepest(kind: GeoTileKind): Promise<number> {
    const kept = zooms.get(kind)
    if (kept?.generation === tileReader().generation) return kept.zoom
    const zoom = tileReader().deepest(kind)
    zoom.catch(() => zooms.delete(kind))
    zooms.set(kind, { generation: tileReader().generation, zoom })
    return zoom
}

/** A tile's ground as pictures; `borders` is `null` where there are none. */
export interface GroundPixels {
    readonly paint: Uint8Array
    readonly borders: Uint8Array | null
}

const STATES_FROM = 4

/** The ground under a tile: roads as wide as they read. */
export const groundPixels = new Shelf<GroundPixels>("map", 24, async (z, x, y, need) => {
    const data = await covering(z, x, y, need)
    if (!data) return null
    const meters = worldMeters(toLatitude((y + 0.5) / 2 ** z)) / 2 ** z
    return inTurn(tileKey(z, x, y), () => {
        // Across a continent the lines between states are a net over it.
        const boundaries = data.features.boundaries.filter((b) => b.level === "country" || z >= STATES_FROM)
        return bakeGround({ ...data.features, boundaries }, data.window, mapWidths(z, meters), 1.6)
    })
})

export const heights: Shelf<HeightTile> = new Shelf<HeightTile>("terrain", 64, async (z, x, y, need) => {
    const found = await tileReader().resolve("terrain", z, x, y)
    if (found) {
        const tile = await decodeHeights(found.bytes)
        return found.z === z ? tile : { ...enlarged(tile, z - found.z, x, y), from: found.z }
    }
    // Past the edge of a set cut for one area the ground goes on from the zooms above, not down to the sea.
    const above = z > 0 ? await need(heights, tileKey(z - 1, Math.floor(x / 2), Math.floor(y / 2))) : null
    return above && { ...enlarged(above, 1, x, y), from: above.from ?? z - 1 }
})

/** The part of a shallower tile that covers `x/y`, `levels` zooms down. */
function enlarged(tile: HeightTile, levels: number, x: number, y: number): HeightTile {
    const up = 2 ** levels
    const { size, data: from } = tile
    const data = new Float32Array(size * size)
    const along = (k: number, at: number): [number, number, number] => {
        const p = Math.max(0, Math.min(size - 1, ((at % up) + (k + 0.5) / size) * (size / up) - 0.5))
        const i = Math.floor(p)
        return [i, Math.min(size - 1, i + 1), p - i]
    }
    for (let j = 0; j < size; j++) {
        const [top, bottom, v] = along(j, y)
        for (let i = 0; i < size; i++) {
            const [left, right, u] = along(i, x)
            const row = (r: number) => from[r * size + left] * (1 - u) + from[r * size + right] * u
            data[j * size + i] = row(top) * (1 - v) + row(bottom) * v
        }
    }
    return { size, data }
}

/** The ground heights under a tile and a little round it, once they are in; `null` where there are none. */
export async function groundUnder(z: number, x: number, y: number, need: Need): Promise<((x: number, y: number) => number) | null> {
    // Deeper than the data goes, the ground is read across its own tiles: enlarged one by one, their edges would show.
    const deep = Math.min(z, await deepest("terrain"))
    const own = await need(heights, tileKey(deep, Math.floor(x / 2 ** (z - deep)), Math.floor(y / 2 ** (z - deep))))
    if (!own) return null
    const at = own.from ?? deep
    const n = 2 ** at
    const up = 2 ** (z - at)
    const tiles = new Map<string, HeightTile | null>()
    const span = (k: number) => [Math.floor((k - 0.05) / up), Math.floor((k + 1.05) / up)]
    const [[left, right], [top, bottom]] = [span(x), span(y)]
    const keys: string[] = []
    for (let j = Math.max(0, top); j <= Math.min(n - 1, bottom); j++) for (let i = left; i <= right; i++) keys.push(tileKey(at, i, j))
    await Promise.all(keys.map(async (key) => tiles.set(key, await need(heights, key))))
    const sample = heightSampler(at, (key) => tiles.get(key))
    return up > 1 ? softened(sample, 1 / (n * own.size)) : sample
}

/** The zoom buildings are drawn from: the first at which every one of them is in the data. */
export const BUILDING_ZOOM = 14

/** Every building of a tile, its outline in fractions of it; `null` where the data has none. */
export async function footprintsOf(z: number, x: number, y: number): Promise<Footprint[] | null> {
    // An archive that goes to 15 merges small buildings at 14: read the four tiles below instead.
    const at = Math.max(z, Math.min(15, await deepest("buildings")))
    const down = 2 ** (at - z)
    const parts = await Promise.all(
        Array.from({ length: down * down }, async (_, i) => {
            const [px, py] = [i % down, Math.floor(i / down)]
            return { px, py, found: await tileReader().resolve("buildings", at, x * down + px, y * down + py) }
        }),
    )
    if (parts.every((part) => part.found === null)) return null
    return inTurn(tileKey(z, x, y), () => {
        const all: Footprint[] = []
        for (const { px, py, found } of parts) {
            if (!found) continue
            // Where the data stops short of `z`, `found` is a tile above and this one a window of it.
            const up = 2 ** (at - found.z)
            const [ox, oy] = [(x * down + px) / up - found.x, (y * down + py) / up - found.y]
            for (const f of footprints(found.bytes)) {
                const rings = f.rings.map((ring) => Float32Array.from(ring, (v, i) => ((v - (i % 2 === 0 ? ox : oy)) * up + (i % 2 === 0 ? px : py)) / down))
                if (down > 1 && !ownedBy(rings[0], px, py, down)) continue
                all.push({ ...f, rings })
            }
        }
        return all
    })
}

/** Whether the middle of an outline lies in the part of the tile its own data tile covers: its neighbour has it too. */
function ownedBy(ring: Float32Array, px: number, py: number, down: number): boolean {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i < ring.length; i += 2) {
        minX = Math.min(minX, ring[i])
        maxX = Math.max(maxX, ring[i])
        minY = Math.min(minY, ring[i + 1])
        maxY = Math.max(maxY, ring[i + 1])
    }
    return Math.floor(((minX + maxX) / 2) * down) === px && Math.floor(((minY + maxY) / 2) * down) === py
}

/** Straight cells a side of a tile's ground is cut into: even, so every other corner is one of the tile above. */
export const CELLS = 32
/** Texels across the picture of its slopes; ground enlarged from a shallower tile has no more to show than the fewer. */
const SLOPES = 256
const FEWER = 96

/** A mesh as its arrays. */
export interface SheetArrays {
    readonly position: Float32Array
    readonly normal: Float32Array
    readonly uv: Float32Array
    readonly color: Float32Array
    readonly index: Uint32Array
}

/**
 * A tile as a sheet of cells with a hem hanging from its edge, which closes the hairlines between it and coarser
 * neighbours. `position` is `[across, metres, down]` and `color` `[metres it stands at before, hem, 0]`: those of `from`,
 * else of the tile above.
 */
export function sheetArrays(cells: number, heights: Float32Array | null, from?: Float32Array): SheetArrays {
    const side = cells + 1
    const corners = side * side + 4 * side
    const position = new Float32Array(corners * 3)
    const color = new Float32Array(corners * 3)
    const uv = new Float32Array(corners * 2)
    const normal = new Float32Array(corners * 3)
    const index = new Uint32Array(cells * cells * 6 + 4 * cells * 6)
    const high = (i: number, j: number) => (heights ? heights[j * side + i] : 0)
    /** The height the tile above has here, whose corners are every other one. */
    const above = (i: number, j: number) => {
        if (from) return from[j * side + i]
        const [a, b] = [i & 1, j & 1]
        if (!a && !b) return high(i, j)
        // Along the diagonal its cells are split by.
        if (a && b) return (high(i - 1, j - 1) + high(i + 1, j + 1)) / 2
        return a ? (high(i - 1, j) + high(i + 1, j)) / 2 : (high(i, j - 1) + high(i, j + 1)) / 2
    }
    let v = 0
    const put = (i: number, j: number, hem: number) => {
        position.set([i / cells, high(i, j), j / cells], v * 3)
        color.set([cells > 1 ? above(i, j) : 0, hem, 0], v * 3)
        uv.set([i / cells, j / cells], v * 2)
        normal[v * 3 + 1] = 1
        return v++
    }
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) put(i, j, 0)
    let t = 0
    for (let j = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++) {
            const [a, b, c, d] = [j * side + i, j * side + i + 1, (j + 1) * side + i, (j + 1) * side + i + 1]
            index.set([a, d, b, a, c, d], t)
            t += 6
        }
    }
    for (const at of [(k: number) => [k, 0], (k: number) => [k, cells], (k: number) => [0, k], (k: number) => [cells, k]]) {
        const from = v
        for (let k = 0; k <= cells; k++) put(at(k)[0], at(k)[1], 1)
        for (let k = 0; k < cells; k++) {
            const [a, b] = [at(k)[1] * side + at(k)[0], at(k + 1)[1] * side + at(k + 1)[0]]
            index.set([a, b, from + k, b, from + k + 1, from + k], t)
            t += 6
        }
    }
    return { position, normal, uv, color, index }
}

/** The way a tile's ground faces, east and south, as roots of the slopes so a plain's few in a thousand are kept. */
function slopesOf(sample: (x: number, y: number) => number, z: number, x: number, y: number, meters: number, side: number): Uint8Array {
    const n = 2 ** z
    const heights = smoothHeights(sample, x / n, y / n, 1 / (n * side), side)
    // Slopes flatten as a map zooms out, so far zooms are drawn steeper.
    const steep = (1.2 ** Math.max(0, 14 - z) * side) / (2 * meters)
    const pixels = new Uint8Array(side * side * 4).fill(255)
    const row = side + 2
    for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
            const at = (j + 1) * row + i + 1
            const nx = (heights[at - 1] - heights[at + 1]) * steep
            const nz = (heights[at - row] - heights[at + row]) * steep
            const l = Math.hypot(nx, 1, nz)
            const out = (j * side + i) * 4
            pixels[out] = 128 + Math.round(Math.sign(nx) * Math.sqrt(Math.abs(nx) / l) * 127)
            pixels[out + 1] = 128 + Math.round(Math.sign(nz) * Math.sqrt(Math.abs(nz) / l) * 127)
        }
    }
    return pixels
}

/** A tile's hills: metres over the sea at the corners of its cells, and the picture of its slopes, `side` across. */
export interface LandShape {
    readonly heights: Float32Array
    readonly sheet: SheetArrays
    readonly slopes: Uint8Array
    readonly side: number
}

export const landShapes = new Shelf<LandShape>("terrain", 8, async (z, x, y, need) => {
    const sample = await groundUnder(z, x, y, need)
    if (!sample) return null
    const side = z > (await deepest("terrain")) ? FEWER : SLOPES
    return inTurn(tileKey(z, x, y), () => {
        const n = 2 ** z
        const heights = new Float32Array((CELLS + 1) ** 2)
        for (let j = 0; j <= CELLS; j++) for (let i = 0; i <= CELLS; i++) heights[j * (CELLS + 1) + i] = Math.max(0, sample((x + i / CELLS) / n, (y + j / CELLS) / n))
        const meters = worldMeters(toLatitude((y + 0.5) / n)) / n
        return { heights, sheet: sheetArrays(CELLS, heights), slopes: slopesOf(sample, z, x, y, meters, side), side }
    })
})

/** Cells across a tile's map of its roofs. */
export const ROOFS = 512

/** A tile's buildings, and what stands among them. */
export interface BlockArrays {
    /** One mesh for each of `STOREYS`: every building, then only the taller ones; `null` for none. */
    readonly meshes: readonly (SheetArrays | null)[]
    readonly outlines: Outlines
    readonly trees: { readonly position: Float32Array; readonly uv: Float32Array; readonly color: Float32Array; readonly index: Uint32Array } | null
    /** The shade buildings leave on the ground at their feet, `null` for none. */
    readonly contact: Uint8Array | null
    /** The roof over each cell, in units of four metres over the ground. */
    readonly roofs: Uint8Array
}

function roofsOf(all: readonly Footprint[]): Uint8Array {
    const roofs = new Uint8Array(ROOFS * ROOFS)
    // By height, so a cell keeps the tallest over it: one pass for each band rather than for each building.
    const bands = new Map<number, Float32Array[]>()
    for (const f of all) {
        const band = Math.min(255, Math.max(1, Math.round(f.height / 4)))
        const list = bands.get(band) ?? []
        list.push(Float32Array.from(f.rings[0], (v) => v * ROOFS))
        bands.set(band, list)
    }
    for (const [band, rings] of [...bands].sort((a, b) => a[0] - b[0])) {
        const cells = filled(rings, ROOFS, ROOFS)
        for (let i = 0; i < cells.length; i++) if (cells[i]) roofs[i] = band
    }
    return roofs
}

function contactOf(roofs: Uint8Array): Uint8Array {
    let shade: Float32Array = Float32Array.from(roofs, (v) => (v > 0 ? Math.min(1, 0.55 + v / 40) : 0))
    const reach = 3
    for (const [step, turn] of [[1, ROOFS], [ROOFS, 1], [1, ROOFS], [ROOFS, 1]]) {
        const next = new Float32Array(shade.length)
        for (let line = 0; line < ROOFS; line++) {
            const from = line * turn
            const first = shade[from]
            const last = shade[from + (ROOFS - 1) * step]
            let sum = first * reach
            for (let k = 0; k <= reach; k++) sum += shade[from + k * step]
            for (let k = 0, i = from; k < ROOFS; k++, i += step) {
                next[i] = sum / (2 * reach + 1)
                sum += (k + reach + 1 < ROOFS ? shade[i + (reach + 1) * step] : last) - (k >= reach ? shade[i - reach * step] : first)
            }
        }
        shade = next
    }
    const pixels = new Uint8Array(ROOFS * ROOFS * 4).fill(255)
    shade.forEach((v, i) => (pixels[i * 4] = Math.round(v * 255)))
    return pixels
}

const MOST_TREES = 5000

export const blockArrays = new Shelf<BlockArrays>("building", 8, async (z, x, y, need) => {
    const [all, ground, paint] = await Promise.all([
        tileReader().has("buildings") ? footprintsOf(z, x, y) : null,
        tileReader().has("terrain") ? groundUnder(z, x, y, need) : null,
        tileReader().has("map") ? need(groundPixels, tileKey(z, x, y)) : null,
    ])
    if (!all && !paint) return null
    const n = 2 ** z
    const meters = worldMeters(toLatitude((y + 0.5) / n)) / n
    const high = (u: number, v: number) => (ground ? Math.max(0, ground((x + u) / n, (y + v) / n)) : 0)
    const list = all ?? []
    // A city block goes up before the next is begun, and before the ground is any sharper.
    let begun = 1
    const step = <T>(job: () => T) => inTurn(tileKey(z, x, y), job, (begun += 0.1))
    const shapes: BuildingMesh[] = []
    for (const over of STOREYS) shapes.push(await step(() => buildingMesh(over === 0 ? list : list.filter((f) => f.height > over), meters)))
    const roofs = await step(() => roofsOf(list))
    const contact = list.length > 0 ? await step(() => contactOf(roofs)) : null
    return step(() => {
        const meshes = shapes.map((mesh) => {
            if (mesh.index.length === 0) return null
            const { position, normal, centre: uv, index } = mesh
            // On the lowest ground around it, dug into a slope rather than hanging off one.
            const color = buildingColors(mesh, ground && ((b) => {
                let low = Infinity
                for (let i = 0; i < b.outline.length; i += 2) low = Math.min(low, high(b.outline[i], b.outline[i + 1]))
                return low
            }))
            return { position, normal, uv, color, index }
        })
        const spots = paint ? treeSpots(paint.paint, shapes[0], { z, x, y }, meters) : []
        // Thinned evenly, not cut off along one edge.
        const kept = spots.length > MOST_TREES ? spots.filter(([, , seed]) => seed < MOST_TREES / spots.length) : spots
        const crowns = kept.length > 0 ? treeMesh(kept.map(([u, v, seed]) => ({ x: u, z: v, seed, ground: high(u, v) })), 1 / meters) : null
        return { meshes, outlines: outlinesOf(shapes[0]), trees: crowns, contact, roofs }
    })
})

export interface PlacedName {
    /** The same place on another tile. */
    readonly id: string
    readonly kind: NameKind
    /** In worlds. */
    readonly x: number
    readonly y: number
    readonly from: number
    readonly weight: number
    readonly names: Readonly<Record<string, string>>
}

export interface PlacedStreet {
    readonly kind: RoadKind
    readonly name: string
    /** How long the stretch the name is written along is, in fractions of its tile. */
    readonly length: number
    /** `STREET_STEPS` equal steps along that, `x, y` in worlds: a picture walks every street it shows. */
    readonly world: Float64Array
}

export interface Names {
    readonly places: readonly PlacedName[]
    readonly streets: readonly PlacedStreet[]
}

export const STREET_STEPS = 16

/** Texels of a 512 px tile a street has to run for its name. */
const SHORTEST = 70

/** The names on a tile: places that stand on it, and streets whose middle does. */
export const placedNames = new Shelf<Names>("map", 8, async (z, x, y, need) => {
    const data = await covering(z, x, y, need)
    if (!data) return null
    const { window, features } = data
    const n = 2 ** z
    const inX = (v: number) => (v - window.x) / window.size
    const inY = (v: number) => (v - window.y) / window.size
    const own = (u: number, v: number) => u >= 0 && v >= 0 && u < 1 && v < 1
    const places = features.places.flatMap((p) => {
        const [u, v] = [inX(p.x), inY(p.y)]
        if (!own(u, v)) return []
        const at = (x + u) / n
        return [{ ...p, id: `${p.kind}:${p.names[""] ?? p.names.en}:${Math.round(at * 4096)}`, x: at, y: (y + v) / n }]
    })
    const streets: PlacedStreet[] = []
    if (z >= 14) {
        const longest = new Map<string, Omit<PlacedStreet, "world"> & { line: Float32Array }>()
        for (const { kind, name, lines } of features.streets) {
            for (const points of lines) {
                let length = 0
                for (let i = 2; i < points.length; i += 2) length += Math.hypot(points[i] - points[i - 2], points[i + 1] - points[i - 1])
                length /= window.size
                if (length * 512 < SHORTEST || length <= (longest.get(name)?.length ?? 0)) continue
                const mid = pointAlong(points, (length * window.size) / 2)
                if (!own(inX(mid[0]), inY(mid[1]))) continue
                const line = Float32Array.from(points, (v, i) => (i % 2 === 0 ? inX(v) : inY(v)))
                longest.set(name, { kind, name, line, length })
            }
        }
        for (const { line, ...street } of longest.values()) {
            const world = new Float64Array((STREET_STEPS + 1) * 2)
            for (let i = 0; i <= STREET_STEPS; i++) {
                const [u, v] = pointAlong(line, (street.length * i) / STREET_STEPS)
                world.set([(x + u) / n, (y + v) / n], i * 2)
            }
            streets.push({ ...street, world })
        }
    }
    return places.length + streets.length > 0 ? { places, streets } : null
})

export function pointAlong(points: ArrayLike<number>, distance: number): [x: number, y: number] {
    let left = distance
    for (let i = 2; i < points.length; i += 2) {
        const [ax, ay, bx, by] = [points[i - 2], points[i - 1], points[i], points[i + 1]]
        const step = Math.hypot(bx - ax, by - ay)
        if (left <= step && step > 0) return [ax + ((bx - ax) * left) / step, ay + ((by - ay) * left) / step]
        left -= step
    }
    return [points[points.length - 2], points[points.length - 1]]
}

/** Forgets every tile and how deep the sets go, for tests and for other tiles. */
export function clearBaked(): void {
    clearShelves()
    zooms.clear()
}
