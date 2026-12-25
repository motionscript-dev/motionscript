import { decodePng } from "./png"
import { tileKey } from "./mercator"

/** One tile of ground heights, in metres, rows from the north. */
export interface HeightTile {
    readonly size: number
    readonly data: Float32Array
    /** The zoom it was measured at, when it is a part of a shallower tile. */
    readonly from?: number
}

/** Reads Terrarium elevation (AWS Terrain Tiles, Mapterhorn): `red * 256 + green + blue / 256 - 32768` metres. */
export async function decodeHeights(bytes: Uint8Array): Promise<HeightTile> {
    const { width, height, channels, data } = await decodePng(bytes)
    if (width !== height || channels < 3) throw new Error("an elevation tile that is not a square RGB image")
    const out = new Float32Array(width * height)
    for (let i = 0, at = 0; i < out.length; i++, at += channels) out[i] = data[at] * 256 + data[at + 1] + data[at + 2] / 256 - 32768
    return { size: width, data: out }
}

/** How high the ground stands at a world point, filtered between samples and across tiles; 0 where no tile answers. */
export function heightSampler(z: number, tileAt: (key: string) => HeightTile | null | undefined): (x: number, y: number) => number {
    const n = 2 ** z
    let lastX = NaN
    let lastY = NaN
    let last: HeightTile | null | undefined
    let size = 0
    const tile = (tx: number, ty: number) => {
        if (tx === lastX && ty === lastY) return last
        lastX = tx
        lastY = ty
        last = tileAt(tileKey(z, tx, ty))
        if (last) size = last.size
        return last
    }
    const texel = (ix: number, iy: number): number => {
        const row = Math.max(0, Math.min(n * size - 1, iy))
        const tx = Math.floor(ix / size)
        const ty = Math.floor(row / size)
        const from = tile(tx, ty)
        return from ? from.data[(row - ty * size) * size + (ix - tx * size)] : 0
    }
    return (x, y) => {
        const own = tile(Math.floor(x * n), Math.floor(y * n))
        if (!own) return 0
        const px = x * n * size - 0.5
        const py = y * n * size - 0.5
        const ix = Math.floor(px)
        const iy = Math.floor(py)
        const fx = px - ix
        const fy = py - iy
        const [u, v] = [ix - lastX * size, iy - lastY * size]
        if (u >= 0 && v >= 0 && u < size - 1 && v < size - 1) {
            const { data } = own
            const at = v * size + u
            return (data[at] * (1 - fx) + data[at + 1] * fx) * (1 - fy) + (data[at + size] * (1 - fx) + data[at + size + 1] * fx) * fy
        }
        const top = texel(ix, iy) * (1 - fx) + texel(ix + 1, iy) * fx
        const bottom = texel(ix, iy + 1) * (1 - fx) + texel(ix + 1, iy + 1) * fx
        return top * (1 - fy) + bottom * fy
    }
}

/** The same ground without the creases between samples, which light shows once they are drawn large; `step` worlds apart. */
export function softened(sample: (x: number, y: number) => number, step: number): (x: number, y: number) => number {
    const d = step * 0.75
    return (x, y) =>
        sample(x, y) / 4
        + (sample(x - d, y) + sample(x + d, y) + sample(x, y - d) + sample(x, y + d)) / 8
        + (sample(x - d, y - d) + sample(x + d, y - d) + sample(x - d, y + d) + sample(x + d, y + d)) / 16
}

/**
 * Heights on a grid `side` squared and one beyond each edge, `step` worlds apart. Elevation tiles are cut one by one and
 * their slopes do not quite meet, so the heights are smoothed: unsmoothed, every edge is a hairline.
 */
export function smoothHeights(sample: (x: number, y: number) => number, x: number, y: number, step: number, side: number): Float32Array {
    const wide = side + 4
    const raw = new Float32Array(wide * wide)
    for (let j = 0; j < wide; j++) for (let i = 0; i < wide; i++) raw[j * wide + i] = Math.max(0, sample(x + (i - 1.5) * step, y + (j - 1.5) * step))
    const out = new Float32Array((side + 2) ** 2)
    const row = (k: number) => raw[k - 1] + 2 * raw[k] + raw[k + 1]
    for (let j = 0; j < side + 2; j++) {
        for (let i = 0; i < side + 2; i++) {
            const at = (j + 1) * wide + i + 1
            out[j * (side + 2) + i] = (row(at - wide) + 2 * row(at) + row(at + wide)) / 16
        }
    }
    return out
}
