import { inflateZlib } from "./inflate"

/** Pixels of an image, a byte per channel. */
export interface Pixels {
    readonly width: number
    readonly height: number
    readonly channels: number
    readonly data: Uint8Array
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 }

/**
 * Reads the PNGs elevation comes in (8 bits a channel, not interlaced) byte for byte. A canvas would be shorter, but
 * its colour management may nudge a value, and one step of a height's red channel is 256 metres; Node has none either.
 */
export async function decodePng(bytes: Uint8Array): Promise<Pixels> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47) throw new Error("not a PNG")
    let width = 0
    let height = 0
    let channels = 0
    const packed: Uint8Array[] = []
    for (let at = 8; at + 8 <= bytes.length;) {
        const length = view.getUint32(at)
        const kind = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7])
        const body = at + 8
        if (kind === "IHDR") {
            width = view.getUint32(body)
            height = view.getUint32(body + 4)
            channels = CHANNELS[bytes[body + 9]] ?? 0
            if (bytes[body + 8] !== 8 || channels === 0 || bytes[body + 12] !== 0) {
                throw new Error("a PNG that is not 8 bits a channel, or is indexed or interlaced")
            }
        } else if (kind === "IDAT") packed.push(bytes.subarray(body, body + length))
        else if (kind === "IEND") break
        at = body + length + 4
    }
    const joined = new Uint8Array(packed.reduce((sum, part) => sum + part.length, 0))
    let end = 0
    for (const part of packed) {
        joined.set(part, end)
        end += part.length
    }
    return { width, height, channels, data: unfilter(await inflateZlib(joined), width, height, channels) }
}

function unfilter(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
    const stride = width * bpp
    if (raw.length < (stride + 1) * height) throw new Error("a PNG is cut short")
    const out = new Uint8Array(stride * height)
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)]
        const from = y * (stride + 1) + 1
        const row = y * stride
        for (let i = 0; i < stride; i++) {
            const left = i >= bpp ? out[row + i - bpp] : 0
            const up = y > 0 ? out[row + i - stride] : 0
            let guess = 0
            if (filter === 1) guess = left
            else if (filter === 2) guess = up
            else if (filter === 3) guess = (left + up) >> 1
            else if (filter === 4) {
                const corner = y > 0 && i >= bpp ? out[row + i - stride - bpp] : 0
                const p = left + up - corner
                const a = Math.abs(p - left)
                const b = Math.abs(p - up)
                const c = Math.abs(p - corner)
                guess = a <= b && a <= c ? left : b <= c ? up : corner
            }
            out[row + i] = raw[from + i] + guess
        }
    }
    return out
}
