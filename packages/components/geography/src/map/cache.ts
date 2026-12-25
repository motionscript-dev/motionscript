import { Geo, Tex } from "@motionscript/sdk"

import { CELLS, ROOFS, clearBaked, sheetArrays, type Names, type SheetArrays } from "./bake"
import type { Outlines } from "./buildings"
import { maker } from "./pool"
import { TILE_SIDE } from "./raster"
import { Shelf } from "./shelf"

type Buffer = ReturnType<typeof Geo.buffer>
type DataTexture = ReturnType<typeof Tex.data>

/** What `bake.ts` makes of a tile, as the engine draws it. */

/** How a map asks for its tiles: one not in yet is drawn from the one above it, or left out. */
export const BEHIND = { before: "export" } as const

const picture = (pixels: Uint8Array, side: number, options: object = {}) => Tex.data(pixels, side, side, { colorSpace: "linear", ...options })
const mesh = (arrays: SheetArrays): Buffer => Geo.buffer({ ...arrays, staticData: true })

/** A tile's ground, as the textures a shader reads. */
export interface GroundTile {
    readonly paint: DataTexture
    readonly borders: DataTexture
}

/** Nothing near: what a tile with no borders, or not here yet, reads. */
export const NOTHING: DataTexture = Tex.data([0, 0, 0, 0], 1, 1, { colorSpace: "linear" })
/** Level ground, as a picture of slopes. */
export const LEVEL: DataTexture = Tex.data([128, 128, 128, 128], 1, 1, { colorSpace: "linear" })

export const mapGround = new Shelf<GroundTile>("map", 96, async (z, x, y, need) => {
    const made = await need(maker("ground", z, x, y), `${z}/${x}/${y}`)
    return made && { paint: picture(made.paint, TILE_SIDE, { anisotropy: 1 }), borders: made.borders ? picture(made.borders, TILE_SIDE, { anisotropy: 1 }) : NOTHING }
})

/** A tile's ground: its shape, and the way it faces as a texture. */
export interface Landform {
    readonly geometry: Buffer
    readonly slopes: DataTexture
    /** Metres over the sea at the corners of its cells, rows from the north. */
    readonly heights: Float32Array
}

/** {@link sheetArrays}, as a mesh. */
export function sheet(cells: number, heights: Float32Array | null, from?: Float32Array): Buffer {
    return mesh(sheetArrays(cells, heights, from))
}

export const landforms = new Shelf<Landform>("terrain", 96, async (z, x, y, need) => {
    const made = await need(maker("land", z, x, y), `${z}/${x}/${y}`)
    return made && { geometry: mesh(made.sheet), slopes: picture(made.slopes, made.side), heights: made.heights }
})

/** A tile's buildings, and what stands among them (`BlockArrays`). */
export interface Block {
    readonly meshes: readonly (Buffer | null)[]
    readonly outlines: Outlines
    readonly trees: Buffer | null
    readonly contact: DataTexture
    readonly roofs: Uint8Array
}

export const blocks = new Shelf<Block>("building", 48, async (z, x, y, need) => {
    const made = await need(maker("blocks", z, x, y), `${z}/${x}/${y}`)
    return made && {
        meshes: made.meshes.map((m) => m && mesh(m)),
        outlines: made.outlines,
        trees: made.trees && Geo.buffer({ ...made.trees, staticData: true }),
        contact: made.contact ? picture(made.contact, ROOFS) : NOTHING,
        roofs: made.roofs,
    }
})

export const names = new Shelf<Names>("map", 192, (z, x, y, need) => need(maker("names", z, x, y), `${z}/${x}/${y}`))

/** How high the ground is drawn at a point of a tile, in metres. */
export function heightOn({ heights }: Pick<Landform, "heights">, u: number, v: number): number {
    const [px, py] = [Math.max(0, Math.min(CELLS, u * CELLS)), Math.max(0, Math.min(CELLS, v * CELLS))]
    const [i, j] = [Math.min(CELLS - 1, Math.floor(px)), Math.min(CELLS - 1, Math.floor(py))]
    const [fx, fy] = [px - i, py - j]
    const at = j * (CELLS + 1) + i
    const [a, b, c, d] = [heights[at], heights[at + 1], heights[at + CELLS + 1], heights[at + CELLS + 2]]
    return fx >= fy ? a + (b - a) * fx + (d - b) * fy : a + (d - c) * fx + (c - a) * fy
}

/** Forgets every tile, for tests. */
export const clearGeoTiles = clearBaked
