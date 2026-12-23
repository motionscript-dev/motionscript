/// <reference types="node" />
import { deflateSync } from "node:zlib"

// Tiles written by hand, so a decoder is read against the formats and not against itself.

type Value = string | number | boolean
export interface Feature {
    readonly type: 1 | 2 | 3
    /** Lines or rings in tile units (4096 across), rings unclosed. */
    readonly parts: readonly (readonly [number, number])[][]
    readonly properties?: Readonly<Record<string, Value>>
    readonly id?: number
}

const varint = (value: number): number[] => {
    const out: number[] = []
    let v = value
    while (v >= 0x80) {
        out.push((v % 128) | 0x80)
        v = Math.floor(v / 128)
    }
    return [...out, v]
}
const field = (n: number, wire: number) => varint(n * 8 + wire)
const bytes = (n: number, body: readonly number[]) => [...field(n, 2), ...varint(body.length), ...body]
const text = (n: number, value: string) => bytes(n, [...new TextEncoder().encode(value)])
const zigzag = (v: number) => (v < 0 ? -v * 2 - 1 : v * 2)

function valueOf(value: Value): number[] {
    if (typeof value === "string") return text(1, value)
    if (typeof value === "boolean") return [...field(7, 0), value ? 1 : 0]
    if (Number.isInteger(value) && value >= 0) return [...field(5, 0), ...varint(value)]
    return [...field(3, 1), ...new Uint8Array(new Float64Array([value]).buffer)]
}

function geometry({ type, parts }: Feature): number[] {
    const out: number[] = []
    let [x, y] = [0, 0]
    const put = ([px, py]: readonly [number, number]) => {
        out.push(...varint(zigzag(px - x)), ...varint(zigzag(py - y)))
        ;[x, y] = [px, py]
    }
    for (const part of parts) {
        out.push(...varint(1 * 8 + 1))
        put(part[0])
        out.push(...varint((part.length - 1) * 8 + 2))
        part.slice(1).forEach(put)
        if (type === 3) out.push(...varint(1 * 8 + 7))
    }
    return out
}

export function mvt(layers: Readonly<Record<string, readonly Feature[]>>): Uint8Array {
    return Uint8Array.from(Object.entries(layers).flatMap(([name, features]) => {
        const keys: string[] = []
        const values: Value[] = []
        const at = <T>(list: T[], v: T) => (list.includes(v) ? list.indexOf(v) : list.push(v) - 1)
        const packed = features.map((f) => {
            const tags = Object.entries(f.properties ?? {}).flatMap(([k, v]) => [...varint(at(keys, k)), ...varint(at(values, v))])
            return bytes(2, [...(f.id === undefined ? [] : [...field(1, 0), ...varint(f.id)]), ...bytes(2, tags), ...field(3, 0), f.type, ...bytes(4, geometry(f))])
        })
        return bytes(3, [...field(15, 0), 2, ...text(1, name), ...packed.flat(), ...keys.flatMap((k) => text(3, k)), ...values.flatMap((v) => bytes(4, valueOf(v))), ...field(5, 0), ...varint(4096)])
    }))
}

/** A ring of tile units from corner to corner; clockwise on screen, which is an outer ring. */
export const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

/** A PNG of RGB rows, each written with its own filter in turn, as encoders mix them. */
export function png(width: number, height: number, pixel: (x: number, y: number) => readonly [number, number, number]): Uint8Array {
    const stride = width * 3
    const raw = new Uint8Array(stride * height)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * stride + x * 3)
    const packed = new Uint8Array((stride + 1) * height)
    for (let y = 0; y < height; y++) {
        const filter = y % 5
        packed[y * (stride + 1)] = filter
        for (let i = 0; i < stride; i++) {
            const a = i >= 3 ? raw[y * stride + i - 3] : 0
            const b = y > 0 ? raw[(y - 1) * stride + i] : 0
            const c = i >= 3 && y > 0 ? raw[(y - 1) * stride + i - 3] : 0
            const p = a + b - c
            const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
            const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]
            packed[y * (stride + 1) + 1 + i] = raw[y * stride + i] - guess
        }
    }
    const chunk = (name: string, body: Uint8Array) => {
        const out = new Uint8Array(body.length + 12)
        new DataView(out.buffer).setUint32(0, body.length)
        out.set(new TextEncoder().encode(name), 4)
        out.set(body, 8)
        return out
    }
    const head = new Uint8Array(13)
    new DataView(head.buffer).setUint32(0, width)
    new DataView(head.buffer).setUint32(4, height)
    head.set([8, 2, 0, 0, 0], 8)
    const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(packed)), chunk("IEND", new Uint8Array(0))]
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of parts) {
        out.set(part, at)
        at += part.length
    }
    return out
}

/** Elevation as Terrarium packs it. */
export const terrarium = (meters: number): [number, number, number] => {
    const v = meters + 32768
    return [Math.floor(v / 256), Math.floor(v) % 256, Math.floor((v % 1) * 256)]
}
