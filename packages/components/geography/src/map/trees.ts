import type { BuildingMesh } from "./buildings"
import type { TileAddress } from "./mercator"
import { TILE_BORDER, TILE_SIDE, TILE_TEXELS, filled } from "./raster"

export interface TreeMesh {
    readonly position: Float32Array
    readonly uv: Float32Array
    readonly color: Float32Array
    readonly index: Uint32Array
}

/** Metres between the trees of a wood. */
const TREE_STEP = 15
export const MOST_TREES = 12000

function noise(i: number, j: number, k: number): number {
    const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453
    return s - Math.floor(s)
}

/** Where trees stand on one tile, in fractions of it: over its parks, off its roads, water and buildings. */
export function treeSpots(paint: ArrayLike<number>, mesh: BuildingMesh | null, t: TileAddress, meters: number): [x: number, z: number, seed: number][] {
    const across = Math.floor(meters / TREE_STEP)
    if (across < 1 || paint.length < TILE_SIDE * TILE_SIDE * 4) return []
    const built = mesh && filled(mesh.buildings.map((b) => b.outline).map((ring) => ring.map((v) => v * TILE_TEXELS)), TILE_TEXELS, TILE_TEXELS)
    const out: [number, number, number][] = []
    for (let j = 0; j < across; j++) {
        for (let i = 0; i < across; i++) {
            const seed = noise(t.x * across + i, t.y * across + j, 0)
            // Clearings and lawns: woods are thick in places and open in others.
            if (seed > 0.5) continue
            const x = (i + 0.15 + 0.7 * noise(i, j, t.x + 1)) / across
            const z = (j + 0.15 + 0.7 * noise(i, j, t.y + 2)) / across
            const [px, pz] = [Math.floor(x * TILE_TEXELS), Math.floor(z * TILE_TEXELS)]
            const at = ((pz + TILE_BORDER) * TILE_SIDE + px + TILE_BORDER) * 4
            if (paint[at + 1] < 160 || paint[at] > 90 || paint[at + 2] > 90 || paint[at + 3] > 90) continue
            if (built && built[pz * TILE_TEXELS + px]) continue
            out.push([x, z, seed * 2])
        }
    }
    return out
}

/** Round crowns, `spots` in scene units with their ground. */
export function treeMesh(spots: readonly { x: number; z: number; ground: number; seed: number }[], meter: number): TreeMesh {
    const SIDES = 6
    const corners = SIDES * 2 + 2
    const triangles = SIDES * 4
    const position = new Float32Array(spots.length * corners * 3)
    const uv = new Float32Array(spots.length * corners * 2)
    const color = new Float32Array(spots.length * corners * 3)
    const index = new Uint32Array(spots.length * triangles * 3)
    let v = 0
    let t = 0
    for (const { x, z, ground, seed } of spots) {
        const from = v
        const tall = (7 + seed * 6) * meter
        const wide = tall * (0.36 + 0.1 * noise(seed, 3, 1))
        const put = (px: number, up: number, pz: number) => {
            position.set([x + px, up * tall, z + pz], v * 3)
            uv.set([x, z], v * 2)
            color.set([ground, up, seed], v * 3)
            v++
        }
        put(0, 0.08, 0)
        for (const [up, r] of [[0.38, 1], [0.72, 0.78]]) {
            for (let i = 0; i < SIDES; i++) {
                const a = ((i + seed) / SIDES) * 2 * Math.PI
                put(Math.cos(a) * wide * r, up, Math.sin(a) * wide * r)
            }
        }
        put(0, 1, 0)
        for (let i = 0; i < SIDES; i++) {
            const [a, b] = [from + 1 + i, from + 1 + ((i + 1) % SIDES)]
            const [c, d] = [a + SIDES, b + SIDES]
            index.set([from, a, b, a, c, b, b, c, d, c, from + corners - 1, d], t)
            t += 12
        }
    }
    return { position, uv, color, index }
}
