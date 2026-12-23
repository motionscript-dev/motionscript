import { decodePng } from "./png"
import { tileKey } from "./mercator"

/** One tile of ground heights, in metres, rows from the north. */
export interface HeightTile {
    readonly size: number
    readonly data: Float32Array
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
        if (!tile(Math.floor(x * n), Math.floor(y * n))) return 0
        const px = x * n * size - 0.5
        const py = y * n * size - 0.5
        const ix = Math.floor(px)
        const iy = Math.floor(py)
        const fx = px - ix
        const fy = py - iy
        const top = texel(ix, iy) * (1 - fx) + texel(ix + 1, iy) * fx
        const bottom = texel(ix, iy + 1) * (1 - fx) + texel(ix + 1, iy + 1) * fx
        return top * (1 - fy) + bottom * fy
    }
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

/**
 * A tile's relief as light from the north-west, `side` squared: 128 is level ground, less is shade, more is light.
 * `meters` is how far the tile runs. Slopes flatten as a map zooms out, so far zooms are drawn steeper.
 */
export function hillshade(sample: (x: number, y: number) => number, z: number, x: number, y: number, meters: number, side: number): Uint8Array {
    const n = 2 ** z
    const heights = smoothHeights(sample, x / n, y / n, 1 / (n * side), side)
    const steep = 1.2 ** Math.max(0, 14 - z) / ((2 * meters) / side)
    const out = new Uint8Array(side * side)
    for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
            const at = (j + 1) * (side + 2) + i + 1
            const nx = (heights[at - 1] - heights[at + 1]) * steep
            const ny = (heights[at - side - 2] - heights[at + side + 2]) * steep
            // The sun stands 45 degrees up in the north-west; level ground takes sin 45 of it.
            const lit = (-nx * 0.5 - ny * 0.5 + Math.SQRT1_2) / Math.hypot(nx, ny, 1)
            out[j * side + i] = Math.max(0, Math.min(255, Math.round(128 + (lit - Math.SQRT1_2) * 180)))
        }
    }
    return out
}
