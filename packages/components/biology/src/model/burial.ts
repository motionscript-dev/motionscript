import type { Point } from "./matrix"

/** How far round it a point looks to tell a cleft from a bump. */
const REACH = 0.9

/**
 * How buried each point is among the rest, from 0 on a bump to 1 in a cleft: a point on a flat face has its
 * neighbours all to one side, one inside has them all round. It stands in for the light that never gets there.
 */
export function burial(points: Float32Array, count: number, among: Float32Array): Float32Array {
    const cells = new Map<number, number[]>()
    const cell = (v: number) => Math.floor(v / REACH) + 512
    const key = (x: number, y: number, z: number) => (x * 1024 + y) * 1024 + z
    for (let i = 0; i < among.length; i += 3) {
        const k = key(cell(among[i] as number), cell(among[i + 1] as number), cell(among[i + 2] as number))
        const held = cells.get(k)
        if (held) held.push(i)
        else cells.set(k, [i])
    }
    const out = new Float32Array(count)
    for (let p = 0; p < count; p++) {
        const at: Point = [points[p * 3] as number, points[p * 3 + 1] as number, points[p * 3 + 2] as number]
        const [cx, cy, cz] = [cell(at[0]), cell(at[1]), cell(at[2])]
        const sum: Point = [0, 0, 0]
        let n = 0
        for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (let z = cz - 1; z <= cz + 1; z++) {
            for (const i of cells.get(key(x, y, z)) ?? []) {
                const dx = (among[i] as number) - at[0]
                const dy = (among[i + 1] as number) - at[1]
                const dz = (among[i + 2] as number) - at[2]
                if (dx * dx + dy * dy + dz * dz > REACH * REACH) continue
                sum[0] += dx
                sum[1] += dy
                sum[2] += dz
                n++
            }
        }
        const aside = n > 0 ? Math.hypot(...sum) / n / REACH : 1
        const t = Math.max(0, Math.min(1, (aside - 0.12) / 0.33))
        out[p] = 1 - t * t * (3 - 2 * t)
    }
    return out
}
