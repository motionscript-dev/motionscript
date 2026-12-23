/** Reads Mapbox Vector Tiles (the `.pbf` / `.mvt` a map archive holds), only the layers and values asked for. */

export type MvtValue = string | number | boolean

export interface MvtFeature {
    /** The feature's own id, or 0 where the tile gives none. */
    readonly id: number
    /** 1 point, 2 line, 3 polygon. */
    readonly type: number
    readonly properties: Readonly<Record<string, MvtValue>>
    /** Each part's points as flat `x, y` in tile fractions (0 to 1 across the tile, y down): a line, or a ring without its closing point. */
    readonly parts: readonly Float32Array[]
}

const TEXT = new TextDecoder()

class Reader {
    pos = 0
    private readonly view: DataView
    constructor(readonly bytes: Uint8Array, start = 0, readonly end = bytes.length) {
        this.pos = start
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    }
    varint(): number {
        const bytes = this.bytes
        let value = 0
        let scale = 1
        for (;;) {
            const byte = bytes[this.pos++]
            if (byte === undefined) throw new Error("a vector tile ends in the middle of a number")
            value += (byte & 0x7f) * scale
            if (byte < 0x80) return value
            scale *= 128
        }
    }
    zigzag(): number {
        const n = this.varint()
        return n % 2 === 1 ? -(n + 1) / 2 : n / 2
    }
    /** The bounds of a length-prefixed field, stepped over. */
    span(): [start: number, end: number] {
        const length = this.varint()
        const start = this.pos
        this.pos = start + length
        if (this.pos > this.end) throw new Error("a vector tile is cut short")
        return [start, this.pos]
    }
    text(): string {
        const [start, end] = this.span()
        return TEXT.decode(this.bytes.subarray(start, end))
    }
    skip(wire: number): void {
        if (wire === 0) this.varint()
        else if (wire === 1) this.pos += 8
        else if (wire === 2) this.span()
        else if (wire === 5) this.pos += 4
        else throw new Error(`a vector tile holds a field of unknown kind ${wire}`)
    }
    float(): number {
        this.pos += 4
        return this.view.getFloat32(this.pos - 4, true)
    }
    double(): number {
        this.pos += 8
        return this.view.getFloat64(this.pos - 8, true)
    }
}

function readValue(bytes: Uint8Array, start: number, end: number): MvtValue {
    const r = new Reader(bytes, start, end)
    let value: MvtValue = ""
    while (r.pos < end) {
        const tag = r.varint()
        switch (tag >> 3) {
            case 1: value = r.text(); break
            case 2: value = r.float(); break
            case 3: value = r.double(); break
            case 4: value = twos(r.varint()); break
            case 5: value = r.varint(); break
            case 6: value = r.zigzag(); break
            case 7: value = r.varint() !== 0; break
            default: r.skip(tag & 7)
        }
    }
    return value
}

/** A negative `int64` is written as its 64-bit complement, which reads back as a number near 2^64. */
function twos(n: number): number {
    return n >= 2 ** 63 ? n - 2 ** 64 : n
}

function readParts(bytes: Uint8Array, start: number, end: number, type: number, extent: number): Float32Array[] {
    const r = new Reader(bytes, start, end)
    const parts: Float32Array[] = []
    let points: number[] = []
    let x = 0
    let y = 0
    const close = () => {
        if (points.length >= (type === 3 ? 6 : type === 2 ? 4 : 2)) parts.push(Float32Array.from(points))
        points = []
    }
    while (r.pos < end) {
        const command = r.varint()
        const id = command & 7
        const count = command >> 3
        if (id === 7) continue
        for (let i = 0; i < count; i++) {
            x += r.zigzag()
            y += r.zigzag()
            if (id === 1) close()
            points.push(x / extent, y / extent)
        }
    }
    close()
    return parts
}

function readLayer(bytes: Uint8Array, start: number, end: number): { name: string; features: () => MvtFeature[] } {
    const r = new Reader(bytes, start, end)
    let name = ""
    let extent = 4096
    const keys: string[] = []
    const values: [number, number][] = []
    const features: [number, number][] = []
    while (r.pos < end) {
        const tag = r.varint()
        switch (tag >> 3) {
            case 1: name = r.text(); break
            case 2: features.push(r.span()); break
            case 3: keys.push(r.text()); break
            case 4: values.push(r.span()); break
            case 5: extent = r.varint(); break
            default: r.skip(tag & 7)
        }
    }
    const decoded: (MvtValue | undefined)[] = []
    const valueAt = (i: number): MvtValue => (decoded[i] ??= readValue(bytes, values[i][0], values[i][1]))
    const read = ([from, to]: [number, number]): MvtFeature => {
        const f = new Reader(bytes, from, to)
        const properties: Record<string, MvtValue> = {}
        let id = 0
        let type = 0
        let geometry: [number, number] = [0, 0]
        while (f.pos < to) {
            const tag = f.varint()
            switch (tag >> 3) {
                case 1: id = f.varint(); break
                case 2: {
                    const [start, stop] = f.span()
                    f.pos = start
                    while (f.pos < stop) {
                        const key = keys[f.varint()]
                        const value = f.varint()
                        if (key !== undefined && values[value]) properties[key] = valueAt(value)
                    }
                    break
                }
                case 3: type = f.varint(); break
                case 4: geometry = f.span(); break
                default: f.skip(tag & 7)
            }
        }
        return { id, type, properties, parts: readParts(bytes, geometry[0], geometry[1], type, extent) }
    }
    return { name, features: () => features.map(read) }
}

/** The features of `wanted` layers, by layer name; a layer the tile does not hold is left out. */
export function decodeMvt(bytes: Uint8Array, wanted: ReadonlySet<string>): Map<string, MvtFeature[]> {
    const out = new Map<string, MvtFeature[]>()
    const r = new Reader(bytes)
    while (r.pos < bytes.length) {
        const tag = r.varint()
        if (tag >> 3 !== 3) {
            r.skip(tag & 7)
            continue
        }
        const layer = readLayer(bytes, ...r.span())
        if (wanted.has(layer.name)) out.set(layer.name, [...(out.get(layer.name) ?? []), ...layer.features()])
    }
    return out
}

/** Twice the signed area of a flat ring: positive for a tile's outer rings, negative for its holes. */
export function tileRingArea(ring: ArrayLike<number>): number {
    let sum = 0
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) sum += ring[j] * ring[i + 1] - ring[i] * ring[j + 1]
    return sum
}

/** A polygon feature's rings as polygons, each its outer ring followed by its holes. */
export function polygonsOf(parts: readonly Float32Array[]): Float32Array[][] {
    const out: Float32Array[][] = []
    for (const ring of parts) {
        const area = tileRingArea(ring)
        if (area === 0) continue
        if (area > 0 || out.length === 0) out.push([ring])
        else out[out.length - 1].push(ring)
    }
    return out
}
