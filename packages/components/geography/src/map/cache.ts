import { Tex, type LoadTask } from "@motionscript/sdk"

import { buildingMesh, type BuildingMesh } from "./buildings"
import { decodeHeights, heightSampler, hillshade, type HeightTile } from "./elevation"
import { footprints, mapFeatures, type Footprint, type MapFeatures } from "./features"
import { tileKey, toLatitude, worldMeters } from "./mercator"
import { TILE_SIDE, bakeGround, filled, mapWidths, trueWidths, type TileWindow } from "./raster"
import { geoTiles, type GeoTileKind } from "./tiles"

type DataTexture = ReturnType<typeof Tex.data>

/** The `feature` of the issue a map reports when tiles it draws could not be loaded: one, however many tiles. */
export const TILES_FEATURE = "geo:tiles"

/** How a map asks for its tiles: one not in yet is drawn from the one above it, or left out. */
export const BEHIND = { before: "export" } as const

interface Entry<T> {
    value: T | null | undefined
    /** Why it, or a tile it is made from, could not be read. It stands as it is until it is asked for again. */
    failure: string | null
    holds: number
}

/** Reads a tile that another is made from, which is then as failed as it is. */
type Need = <U>(shelf: Shelf<U>, key: string) => Promise<U | null>

/**
 * Decoded tiles, shared by every map in the process. A tile is held while some frame near the playhead needs it (its
 * loader is freed when that window passes) and for a while after, since a film cuts back.
 */
class Shelf<T> {
    private readonly entries = new Map<string, Entry<T>>()
    private readonly jobs = new Map<string, Promise<T | null>>()
    private readonly loaders = new Map<string, LoadTask>()
    private generation = -1

    constructor(private readonly name: string, private readonly spare: number, private readonly make: (z: number, x: number, y: number, need: Need) => Promise<T | null>) {}

    /** The tile, `null` where there is none, `undefined` while it is not here. */
    peek(key: string): T | null | undefined {
        this.renew()
        return this.entries.get(key)?.value
    }

    /** Why the tile is not here, or not whole; `null` when nothing failed. */
    failure(key: string): string | null {
        return this.entries.get(key)?.failure ?? null
    }

    /** Loads the tile. Never rejects: a rejected loader fails an export outright, where a tile that failed leaves its place empty, is reported (see {@link loader}) and is asked for again by the next call. */
    get(key: string): Promise<T | null> {
        this.renew()
        const kept = this.entries.get(key)
        if (kept && kept.value !== undefined && kept.failure === null) {
            // The latest used is the last to go.
            this.entries.delete(key)
            this.entries.set(key, kept)
            return Promise.resolve(kept.value)
        }
        let job = this.jobs.get(key)
        if (!job) {
            const generation = geoTiles.generation
            const [z, x, y] = key.split("/").map(Number)
            let failure: string | null = null
            const need: Need = async (shelf, of) => {
                const value = await shelf.get(of)
                failure ??= shelf.failure(of)
                return value
            }
            job = this.make(z, x, y, need)
                .then((value) => {
                    if (generation === geoTiles.generation) this.put(key, value, failure)
                    return value
                })
                .catch((error: unknown) => {
                    warnOnce(`[geoMap] could not load the ${this.name} tile ${key}:`, error)
                    if (generation === geoTiles.generation) this.put(key, null, error instanceof Error ? error.message : String(error))
                    return null
                })
                .finally(() => this.jobs.delete(key))
            this.jobs.set(key, job)
        }
        return job
    }

    /** One function per tile, so every map that needs it declares the same loader. */
    loader(key: string): LoadTask {
        let load = this.loaders.get(key)
        if (!load) {
            load = async (report) => {
                const entry = this.entries.get(key) ?? { value: undefined, failure: null, holds: 0 }
                entry.holds++
                this.entries.set(key, entry)
                await this.get(key)
                const failure = this.failure(key)
                if (failure !== null) report({ feature: TILES_FEATURE, message: `Some map tiles could not be loaded, so part of a map is missing: ${failure}` })
                return () => {
                    entry.holds--
                    this.trim()
                }
            }
            this.loaders.set(key, load)
        }
        return load
    }

    clear(): void {
        for (const entry of this.entries.values()) entry.value = undefined
        this.jobs.clear()
    }

    /** Other sources answer other tiles. */
    private renew(): void {
        if (this.generation === geoTiles.generation) return
        this.generation = geoTiles.generation
        this.clear()
    }

    private put(key: string, value: T | null, failure: string | null): void {
        const entry = this.entries.get(key) ?? { value, failure, holds: 0 }
        entry.value = value
        entry.failure = failure
        this.entries.delete(key)
        this.entries.set(key, entry)
        this.trim()
    }

    private trim(): void {
        let spare = 0
        for (const entry of this.entries.values()) if (entry.holds === 0) spare++
        for (const [key, entry] of this.entries) {
            if (spare <= this.spare) break
            if (entry.holds > 0) continue
            this.entries.delete(key)
            spare--
        }
    }
}

const warned = new Set<string>()

function warnOnce(message: string, error: unknown): void {
    // One line a reason, not one a tile: a wrong URL fails them all.
    const reason = error instanceof Error ? error.message.replace(/\d+/g, "#") : String(error)
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn(message, error)
}

const TURN = 8
let lane: Promise<unknown> = Promise.resolve()
let since = 0

/** Runs the heavy jobs one at a time, letting the page draw and answer between them. */
function inTurn<T>(job: () => T): Promise<T> {
    const run = lane.then(async () => {
        if (performance.now() - since > TURN) {
            await new Promise((resolve) => setTimeout(resolve, 0))
            since = performance.now()
        }
        return job()
    })
    lane = run.catch(() => undefined)
    return run
}

/** Features of the data tiles, which several pictures may be cut from. */
const mapData = new Shelf<{ features: MapFeatures; z: number }>("map", 48, async (z, x, y) => {
    const found = await geoTiles.resolve("map", z, x, y)
    return found && (await inTurn(() => ({ features: mapFeatures(found.bytes), z: found.z })))
})

/** The deepest tile that answers for `z/x/y`, and the part of it that one covers. */
async function covering(z: number, x: number, y: number, need: Need): Promise<{ features: MapFeatures; window: TileWindow } | null> {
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

function deepest(kind: GeoTileKind): Promise<number> {
    const kept = zooms.get(kind)
    if (kept?.generation === geoTiles.generation) return kept.zoom
    const zoom = geoTiles.deepest(kind)
    zoom.catch(() => zooms.delete(kind))
    zooms.set(kind, { generation: geoTiles.generation, zoom })
    return zoom
}

/** A tile's ground, as the textures a shader reads. */
export interface GroundTile {
    readonly paint: DataTexture
    readonly borders: DataTexture
    /** Where the tile is sea, `SEA_CELLS` squared; `null` for none. */
    readonly sea: Uint8Array | null
}

const SEA_CELLS = 128

/** Nothing near: what a tile with no borders, or not here yet, reads. */
export const NOTHING: DataTexture = Tex.data([0, 0, 0, 0], 1, 1, { colorSpace: "linear" })
/** Level ground, for `relief`. */
export const LEVEL: DataTexture = Tex.data([128, 128, 128, 128], 1, 1, { colorSpace: "linear" })

function groundShelf(name: string, spare: number, widthsAt: (z: number, meters: number) => ReturnType<typeof trueWidths>, borders: number) {
    return new Shelf<GroundTile>(name, spare, async (z, x, y, need) => {
        const data = await covering(z, x, y, need)
        if (!data) return null
        const meters = worldMeters(toLatitude((y + 0.5) / 2 ** z)) / 2 ** z
        return inTurn(() => {
            // Across a continent the lines between states are a net over it.
            const boundaries = data.features.boundaries.filter((b) => b.level === "country" || z >= STATES_FROM)
            const raster = bakeGround({ ...data.features, boundaries }, data.window, widthsAt(z, meters), borders)
            const texture = (pixels: Uint8Array) => Tex.data(pixels, TILE_SIDE, TILE_SIDE, { colorSpace: "linear", anisotropy: 1 })
            return { paint: texture(raster.paint), borders: raster.borders ? texture(raster.borders) : NOTHING, sea: seaOf(data.features, data.window) }
        })
    })
}

function seaOf({ sea }: MapFeatures, { x, y, size }: TileWindow): Uint8Array | null {
    if (sea.length === 0) return null
    const cells = filled(sea.flat().map((ring) => ring.map((v, i) => ((v - (i % 2 === 0 ? x : y)) / size) * SEA_CELLS)), SEA_CELLS, SEA_CELLS)
    return cells.includes(1) ? cells : null
}

/** Whether a world point is at sea, read from the model's tile of zoom `z` over it. */
export function seaAt(z: number, x: number, y: number): boolean {
    const n = 2 ** z
    const [tx, ty] = [Math.floor(x * n), Math.floor(y * n)]
    const sea = modelGround.peek(tileKey(z, tx, ty))?.sea
    return !!sea && sea[Math.floor((y * n - ty) * SEA_CELLS) * SEA_CELLS + Math.floor((x * n - tx) * SEA_CELLS)] === 1
}

const STATES_FROM = 4

/** Ground drawn as a map: roads as wide as they read. */
export const mapGround = groundShelf("map", 96, mapWidths, 1.6)
/** Ground drawn as a model: roads as wide as they are. */
export const modelGround = groundShelf("map", 100, (_z, meters) => trueWidths(meters), 0)

export const heights: Shelf<HeightTile> = new Shelf<HeightTile>("terrain", 64, async (z, x, y, need) => {
    const found = await geoTiles.resolve("terrain", z, x, y)
    if (found) {
        const tile = await decodeHeights(found.bytes)
        return found.z === z ? tile : enlarged(tile, z - found.z, x, y)
    }
    // Past the edge of a set cut for one area the ground goes on from the zooms above, not down to the sea.
    const above = z > 0 ? await need(heights, tileKey(z - 1, Math.floor(x / 2), Math.floor(y / 2))) : null
    return above && enlarged(above, 1, x, y)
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

/** Light and shade of the terrain under a tile. */
export const relief: Shelf<DataTexture> = new Shelf<DataTexture>("terrain", 96, async (z, x, y, need) => {
    // Deeper than the data goes, the ground is read across its own tiles: enlarged one by one, their edges would show.
    const at = Math.min(z, await deepest("terrain"))
    const n = 2 ** at
    const up = 2 ** (z - at)
    const tiles = new Map<string, HeightTile | null>()
    const span = (k: number) => [Math.floor((k - 0.05) / up), Math.floor((k + 1.05) / up)]
    const [[left, right], [top, bottom]] = [span(x), span(y)]
    const keys: string[] = []
    for (let j = Math.max(0, top); j <= Math.min(n - 1, bottom); j++) for (let i = left; i <= right; i++) keys.push(tileKey(at, i, j))
    await Promise.all(keys.map(async (key) => tiles.set(key, await need(heights, key))))
    if (!tiles.get(tileKey(at, Math.floor(x / up), Math.floor(y / up)))) return null
    return inTurn(() => {
        const side = 256
        const meters = worldMeters(toLatitude((y + 0.5) / 2 ** z)) / 2 ** z
        const shade = hillshade(heightSampler(at, (key) => tiles.get(key)), z, x, y, meters, side)
        const pixels = new Uint8Array(side * side * 4)
        shade.forEach((v, i) => pixels.fill(v, i * 4, i * 4 + 4))
        return Tex.data(pixels, side, side, { colorSpace: "linear" })
    })
})

/** The zoom buildings are drawn from: the first at which every one of them is in the data. */
export const BUILDING_ZOOM = 14

export const buildings = new Shelf<BuildingMesh>("building", 64, async (z, x, y) => {
    // An archive that goes to 15 merges small buildings at 14: read the four tiles below instead.
    const at = Math.max(z, Math.min(15, await deepest("buildings")))
    const down = 2 ** (at - z)
    const parts = await Promise.all(
        Array.from({ length: down * down }, async (_, i) => {
            const [px, py] = [i % down, Math.floor(i / down)]
            return { px, py, found: await geoTiles.resolve("buildings", at, x * down + px, y * down + py) }
        }),
    )
    if (parts.every((part) => part.found === null)) return null
    return inTurn(() => {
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
        return buildingMesh(all, worldMeters(toLatitude((y + 0.5) / 2 ** z)) / 2 ** z)
    })
})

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

/** Forgets every tile, for tests. */
export function clearGeoTiles(): void {
    for (const shelf of [mapData, mapGround, modelGround, heights, relief, buildings]) shelf.clear()
    zooms.clear()
    warned.clear()
}
