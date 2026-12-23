import { gunzipIfNeeded } from "./inflate"

/**
 * Reads a PMTiles v3 archive: a whole tile set in one file, each tile fetched with one byte range. That is what lets
 * plain object storage (Cloudflare R2, S3) serve a map with no tile server.
 */

/** Answers `length` bytes of the archive from `offset`; fewer when it ends first. */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array>

/** Thrown by a reader when the archive was replaced under its name: what was read of it before no longer holds. */
export class ArchiveChanged extends Error {
    constructor() {
        super("the archive changed while it was being read")
    }
}

export interface PmtilesHeader {
    readonly rootOffset: number
    readonly rootLength: number
    readonly metadataOffset: number
    readonly metadataLength: number
    readonly leafOffset: number
    readonly leafLength: number
    readonly tileOffset: number
    readonly tileLength: number
    /** 1 none, 2 gzip, 3 brotli, 4 zstd. */
    readonly internalCompression: number
    readonly tileCompression: number
    /** 1 MVT, 2 PNG, 3 JPEG, 4 WebP, 5 AVIF. */
    readonly tileType: number
    readonly minZoom: number
    readonly maxZoom: number
}

export interface PmtilesEntry {
    readonly tileId: number
    readonly offset: number
    readonly length: number
    /** How many tiles in a row it stands for; 0 for a leaf directory. */
    readonly runLength: number
}

/** The first request, big enough for the header and the root directory of any archive. */
const HEAD = 16384
/** Leaf directories kept: each covers thousands of tiles, so a flight across a country touches a handful. */
const KEPT_LEAVES = 64

/** A tile's place in the archive's order: every tile of the zooms above, then along a Hilbert curve. */
export function tileId(z: number, x: number, y: number): number {
    let id = (4 ** z - 1) / 3
    let n = 2 ** z
    let tx = x
    let ty = y
    while (n > 1) {
        n /= 2
        const rx = tx >= n ? 1 : 0
        const ry = ty >= n ? 1 : 0
        id += n * n * ((3 * rx) ^ ry)
        if (rx) tx -= n
        if (ry) ty -= n
        if (ry === 0) {
            if (rx === 1) {
                tx = n - 1 - tx
                ty = n - 1 - ty
            }
            const swap = tx
            tx = ty
            ty = swap
        }
    }
    return id
}

export function readHeader(bytes: Uint8Array): PmtilesHeader {
    const magic = String.fromCharCode(...bytes.subarray(0, 7))
    if (magic !== "PMTiles") throw new Error("not a PMTiles archive")
    if (bytes[7] !== 3) throw new Error(`a PMTiles archive of version ${bytes[7]}; only version 3 is read`)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const u64 = (at: number) => view.getUint32(at, true) + view.getUint32(at + 4, true) * 2 ** 32
    return {
        rootOffset: u64(8),
        rootLength: u64(16),
        metadataOffset: u64(24),
        metadataLength: u64(32),
        leafOffset: u64(40),
        leafLength: u64(48),
        tileOffset: u64(56),
        tileLength: u64(64),
        internalCompression: bytes[97],
        tileCompression: bytes[98],
        tileType: bytes[99],
        minZoom: bytes[100],
        maxZoom: bytes[101],
    }
}

export function readDirectory(bytes: Uint8Array): PmtilesEntry[] {
    let pos = 0
    const varint = () => {
        let value = 0
        let scale = 1
        for (;;) {
            const byte = bytes[pos++]
            if (byte === undefined) throw new Error("a PMTiles directory is cut short")
            value += (byte & 0x7f) * scale
            if (byte < 0x80) return value
            scale *= 128
        }
    }
    const count = varint()
    const ids = new Array<number>(count)
    const runs = new Array<number>(count)
    const lengths = new Array<number>(count)
    let last = 0
    for (let i = 0; i < count; i++) ids[i] = last += varint()
    for (let i = 0; i < count; i++) runs[i] = varint()
    for (let i = 0; i < count; i++) lengths[i] = varint()
    const out: PmtilesEntry[] = []
    for (let i = 0; i < count; i++) {
        const value = varint()
        // 0 says "right after the one before".
        const offset = value === 0 && i > 0 ? out[i - 1].offset + out[i - 1].length : value - 1
        out.push({ tileId: ids[i], runLength: runs[i], length: lengths[i], offset })
    }
    return out
}

/** The entry holding `id`: its tile, or the leaf directory to look in next. */
export function findEntry(entries: readonly PmtilesEntry[], id: number): PmtilesEntry | null {
    let low = 0
    let high = entries.length - 1
    while (low <= high) {
        const mid = (low + high) >> 1
        if (entries[mid].tileId === id) return entries[mid]
        if (entries[mid].tileId < id) low = mid + 1
        else high = mid - 1
    }
    const before = entries[high]
    if (!before) return null
    return before.runLength === 0 || id - before.tileId < before.runLength ? before : null
}

export class PmtilesArchive {
    private opened: Promise<{ header: PmtilesHeader; root: PmtilesEntry[] }> | null = null
    private readonly leaves = new Map<number, Promise<PmtilesEntry[]>>()

    constructor(private readonly read: RangeReader) {}

    async header(): Promise<PmtilesHeader> {
        return (await this.open()).header
    }

    /** One tile's bytes, unpacked, or `null` where the archive has none. */
    async tile(z: number, x: number, y: number): Promise<Uint8Array | null> {
        try {
            return await this.find(z, x, y)
        } catch (error) {
            if (!(error instanceof ArchiveChanged)) throw error
            this.opened = null
            this.leaves.clear()
            return this.find(z, x, y)
        }
    }

    private async find(z: number, x: number, y: number): Promise<Uint8Array | null> {
        const { header, root } = await this.open()
        if (z < header.minZoom || z > header.maxZoom) return null
        const id = tileId(z, x, y)
        let entries = root
        // The format allows a few levels of leaves; real archives use one.
        for (let depth = 0; depth < 4; depth++) {
            const entry = findEntry(entries, id)
            if (!entry) return null
            if (entry.runLength > 0) {
                return this.unpack(await this.range(header.tileOffset + entry.offset, entry.length), header.tileCompression)
            }
            entries = await this.leaf(header, entry)
        }
        return null
    }

    private open(): Promise<{ header: PmtilesHeader; root: PmtilesEntry[] }> {
        this.opened ??= (async () => {
            const head = await this.read(0, HEAD)
            const header = readHeader(head)
            const end = header.rootOffset + header.rootLength
            const packed = end <= head.length ? head.subarray(header.rootOffset, end) : await this.range(header.rootOffset, header.rootLength)
            return { header, root: readDirectory(await this.unpack(packed, header.internalCompression)) }
        })().catch((error: unknown) => {
            // A failed open is asked again by the next tile.
            this.opened = null
            throw error
        })
        return this.opened
    }

    private leaf(header: PmtilesHeader, entry: PmtilesEntry): Promise<PmtilesEntry[]> {
        let leaf = this.leaves.get(entry.offset)
        if (leaf) this.leaves.delete(entry.offset)
        else {
            leaf = this.range(header.leafOffset + entry.offset, entry.length)
                .then((bytes) => this.unpack(bytes, header.internalCompression))
                .then(readDirectory)
            leaf.catch(() => this.leaves.delete(entry.offset))
            if (this.leaves.size >= KEPT_LEAVES) for (const oldest of this.leaves.keys()) { this.leaves.delete(oldest); break }
        }
        this.leaves.set(entry.offset, leaf)
        return leaf
    }

    private async range(offset: number, length: number): Promise<Uint8Array> {
        const bytes = await this.read(offset, length)
        if (bytes.length < length) throw new Error("a PMTiles archive is cut short")
        return bytes
    }

    private unpack(bytes: Uint8Array, compression: number): Promise<Uint8Array> {
        if (compression > 2) throw new Error("a PMTiles archive packed with brotli or zstd; only gzip is read")
        return gunzipIfNeeded(bytes)
    }
}
