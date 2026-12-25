import { ArchiveChanged, PmtilesArchive, type RangeReader } from "./pmtiles"
import { gunzipIfNeeded } from "./inflate"

/** Answers one tile's bytes, or `null` where there is none. A throw means "could not tell" and is asked again at once, unless the error's `retryable` is `false`. */
export interface GeoTileSource {
    tile(z: number, x: number, y: number): Promise<Uint8Array | null>
    /** The deepest zoom it holds; a map zoomed in further enlarges that one. */
    maxZoom: number | (() => Promise<number>)
}

/**
 * Where tiles come from: a `.pmtiles` archive's URL, a `{z}/{x}/{y}` template, a TileJSON's URL, or a source of your own.
 * A template says its deepest zoom beside it when that is not 14.
 */
export type GeoTiles = string | { readonly url: string; readonly maxZoom?: number } | GeoTileSource

export interface GeoTileSet {
    /** Vector tiles in the OpenMapTiles or the Protomaps schema: water, parks, roads and borders. */
    readonly map?: GeoTiles
    /** Vector tiles with a `building` layer; without it the buildings are the `map`'s own. */
    readonly buildings?: GeoTiles
    /** Terrarium elevation as PNG. */
    readonly terrain?: GeoTiles
}

export type GeoTileKind = "map" | "buildings" | "terrain"

const MISSING: ReadonlySet<number> = new Set([204, 400, 403, 404, 410])
/** A server that ignores ranges answers the whole file: read it once when it is small, refuse it when it is a planet. */
const WHOLE_FILE = 64 * 1024 * 1024

/** Requests in flight at once: a map opening over a city asks for hundreds of tiles. */
const AT_ONCE = 32
let flying = 0
const waiting: (() => void)[] = []

async function polite<T>(request: () => Promise<T>): Promise<T> {
    if (flying >= AT_ONCE) await new Promise<void>((go) => waiting.push(go))
    else flying++
    try {
        return await request()
    } finally {
        const next = waiting.shift()
        if (next) next()
        else flying--
    }
}

function fetched(url: string): Promise<Uint8Array | null> {
    return polite(async () => {
        const response = await fetch(url)
        if (MISSING.has(response.status)) return null
        if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`)
        return new Uint8Array(await response.arrayBuffer())
    })
}

/** Reads byte ranges of `url` over HTTP. */
export function httpRange(url: string): RangeReader {
    let version: string | null = null
    let whole: Uint8Array | null = null
    return (offset, length) => polite(async () => {
        if (whole) return whole.subarray(offset, offset + length)
        const response = await fetch(url, { headers: { range: `bytes=${offset}-${offset + length - 1}` } })
        if (response.status === 200) {
            const size = Number(response.headers.get("content-length") ?? Infinity)
            if (size > WHOLE_FILE) {
                await response.body?.cancel()
                throw new Error(`${url} does not answer byte ranges, which an archive is read by`)
            }
            whole = new Uint8Array(await response.arrayBuffer())
            return whole.subarray(offset, offset + length)
        }
        if (response.status !== 206) {
            await response.body?.cancel()
            throw new Error(`${url} → HTTP ${response.status}`)
        }
        // A new archive uploaded under the same name moves every tile; the directories read before no longer hold.
        const tag = response.headers.get("etag")
        if (tag !== null && version !== null && tag !== version) {
            version = tag
            await response.body?.cancel()
            throw new ArchiveChanged()
        }
        version ??= tag
        return new Uint8Array(await response.arrayBuffer())
    })
}

/** Tiles from a PMTiles archive, by its URL or by a reader of its bytes (a file on disk). */
export function geoPmtilesSource(archive: string | RangeReader): GeoTileSource {
    const file = new PmtilesArchive(typeof archive === "string" ? httpRange(archive) : archive)
    return { tile: (z, x, y) => file.tile(z, x, y), maxZoom: async () => (await file.header()).maxZoom }
}

function templateSource(template: string, maxZoom: number): GeoTileSource {
    return {
        maxZoom,
        tile: async (z, x, y) => {
            const url = template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
            const bytes = await fetched(url)
            return bytes && gunzipIfNeeded(bytes)
        },
    }
}

function tileJsonSource(url: string): GeoTileSource {
    let opened: Promise<GeoTileSource> | null = null
    const open = () => {
        opened ??= fetch(url).then(async (response) => {
            if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`)
            const json = (await response.json()) as { tiles?: string[]; maxzoom?: number }
            if (!json.tiles?.[0]) throw new Error(`${url} is not a TileJSON: it lists no tiles`)
            return templateSource(json.tiles[0], json.maxzoom ?? 14)
        }).catch((error: unknown) => {
            opened = null
            throw error
        })
        return opened
    }
    return {
        tile: async (z, x, y) => (await open()).tile(z, x, y),
        maxZoom: async () => (await open()).maxZoom as number,
    }
}

/** What `tiles` names, opened: each tile's own bytes, unpacked. */
export function geoTileSource(tiles: GeoTiles): GeoTileSource {
    if (typeof tiles !== "string" && "tile" in tiles) return tiles
    const { url, maxZoom } = typeof tiles === "string" ? { url: tiles, maxZoom: undefined } : tiles
    if (/\.pmtiles($|[?#])/.test(url)) return geoPmtilesSource(url)
    if (url.includes("{z}")) return templateSource(url, maxZoom ?? 14)
    return tileJsonSource(url)
}

interface Registered {
    readonly source: GeoTileSource
    maxZoom: Promise<number> | null
    /** When it last failed every try, in ms; `0` once it answers. */
    lostAt: number
}

/** How long after that a source is tried once a tile instead of waited on. */
const LOST_MS = 10_000

class GeoTileRegistry {
    private sets: Partial<Record<GeoTileKind, Registered>>[] = []
    private _generation = 0

    /** Bumps whenever a set of tiles is added or removed. */
    get generation(): number {
        return this._generation
    }

    /** Whether any registered set could answer `kind`. */
    has(kind: GeoTileKind): boolean {
        return this.sets.some((set) => set[kind] !== undefined || (kind === "buildings" && set.map !== undefined))
    }

    /** Adds tiles after every set already registered; the first that has a tile answers. Returns their removal. */
    use(tiles: GeoTileSet): () => void {
        const set: Partial<Record<GeoTileKind, Registered>> = {}
        for (const kind of ["map", "buildings", "terrain"] as const) {
            const given = tiles[kind]
            if (given !== undefined) set[kind] = { source: geoTileSource(given), maxZoom: null, lostAt: 0 }
        }
        this.sets.push(set)
        this._generation++
        return () => {
            const i = this.sets.indexOf(set)
            if (i < 0) return
            this.sets.splice(i, 1)
            this._generation++
        }
    }

    /** Removes every set, for tests. */
    reset(): void {
        this.sets = []
        this._generation++
    }

    /**
     * The tile holding `z/x/y`, from the first set that has it: that tile, or the one above it that a set's data ends
     * at. `null` only when every set answered that it has none.
     */
    async resolve(kind: GeoTileKind, z: number, x: number, y: number): Promise<{ z: number; x: number; y: number; bytes: Uint8Array } | null> {
        if (!this.has(kind)) throw new Error(`No ${kind} tiles registered: call geoTiles.use({ ${kind}: … }) before rendering a map`)
        let failure: unknown = null
        for (const set of [...this.sets]) {
            const from = set[kind] ?? (kind === "buildings" ? set.map : undefined)
            if (!from) continue
            try {
                const at = Math.min(z, await this.reach(from))
                const up = 2 ** (z - at)
                const [tx, ty] = [Math.floor(x / up), Math.floor(y / up)]
                const bytes = await patient(from, () => from.source.tile(at, tx, ty))
                if (bytes && bytes.length > 0) return { z: at, x: tx, y: ty, bytes }
            } catch (error) {
                failure ??= error
            }
        }
        if (failure) throw failure
        return null
    }

    /** The deepest zoom any set holds of `kind`. Throws when none could say. */
    async deepest(kind: GeoTileKind): Promise<number> {
        let deepest = 0
        let failure: unknown = null
        for (const set of this.sets) {
            const from = set[kind] ?? (kind === "buildings" ? set.map : undefined)
            if (from) deepest = Math.max(deepest, await this.reach(from).catch((error: unknown) => {
                failure ??= error
                return 0
            }))
        }
        if (deepest === 0 && failure) throw failure
        return deepest > 0 ? deepest : 14
    }

    private reach(from: Registered): Promise<number> {
        const { maxZoom } = from.source
        if (typeof maxZoom === "number") return Promise.resolve(maxZoom)
        from.maxZoom ??= patient(from, maxZoom).catch((error: unknown) => {
            from.maxZoom = null
            throw error
        })
        return from.maxZoom
    }
}

/**
 * Runs `job`, and again twice after a failure that may pass: one dropped request must not leave a hole in an exported
 * film. A source that has just failed that long is asked only once, or with no connection every frame of a map being
 * moved would wait out the pauses.
 */
async function patient<T>(from: Registered, job: () => Promise<T>): Promise<T> {
    for (let pause = 250; ; pause *= 4) {
        try {
            const answer = await job()
            from.lostAt = 0
            return answer
        } catch (error) {
            if ((error as { retryable?: unknown } | null)?.retryable === false) throw error
            if (pause > 1000 || Date.now() - from.lostAt < LOST_MS) {
                from.lostAt = Date.now()
                throw error
            }
            await new Promise((resolve) => setTimeout(resolve, pause))
        }
    }
}

/**
 * The map, building and terrain tiles every map draws from. Register them once, before rendering:
 *
 *   geoTiles.use({ map: "https://tiles.example.com/map.pmtiles", terrain: "https://tiles.example.com/terrain.pmtiles" })
 */
export const geoTiles = new GeoTileRegistry()

/** What makes a map's tiles reads their bytes through: the registry, or in a worker the map's own at the other end. */
export type TileReader = Pick<GeoTileRegistry, "generation" | "has" | "resolve" | "deepest">

let reader: TileReader = geoTiles

export function tileReader(): TileReader {
    return reader
}

export function readTilesFrom(other: TileReader): void {
    reader = other
}
