/** A turn and a shift: three rows of four, as a structure's `copies` hold them. */
export type Placement = readonly number[]

export const IDENTITY: Placement = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]

export type Point = [number, number, number]

/** `m` applied to the point at `at` of `from`, written to the same place of `to`. */
export function placePoint(m: ArrayLike<number>, offset: number, from: ArrayLike<number>, at: number, to: Float32Array, out: number): void {
    const x = from[at] as number
    const y = from[at + 1] as number
    const z = from[at + 2] as number
    for (let row = 0; row < 3; row++) {
        const r = offset + row * 4
        to[out + row] = (m[r] as number) * x + (m[r + 1] as number) * y + (m[r + 2] as number) * z + (m[r + 3] as number)
    }
}

/** `a` after `b`. */
export function compose(a: Placement, b: Placement): number[] {
    const out: number[] = []
    for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 4; col++) {
            let sum = col === 3 ? (a[row * 4 + 3] as number) : 0
            for (let k = 0; k < 3; k++) sum += (a[row * 4 + k] as number) * (b[k * 4 + col] as number)
            out.push(sum)
        }
    }
    return out
}

/** The eigenvalues of a symmetric matrix and, a column each, their vectors, largest first (Jacobi's turns). */
export function eigen(matrix: readonly (readonly number[])[]): { values: number[]; vectors: number[][] } {
    const n = matrix.length
    const a = matrix.map((row) => [...row])
    const v = a.map((_, i) => a.map((__, j) => (i === j ? 1 : 0)))
    const at = (m: number[][], i: number, j: number) => (m[i] as number[])[j] as number
    for (let sweep = 0; sweep < 32; sweep++) {
        let off = 0
        for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += at(a, p, q) ** 2
        if (off < 1e-20) break
        for (let p = 0; p < n; p++) {
            for (let q = p + 1; q < n; q++) {
                const apq = at(a, p, q)
                if (Math.abs(apq) < 1e-30) continue
                const theta = (at(a, q, q) - at(a, p, p)) / (2 * apq)
                const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
                const c = 1 / Math.sqrt(t * t + 1)
                const s = t * c
                for (let k = 0; k < n; k++) {
                    const [akp, akq] = [at(a, k, p), at(a, k, q)]
                    ;(a[k] as number[])[p] = c * akp - s * akq
                    ;(a[k] as number[])[q] = s * akp + c * akq
                }
                for (let k = 0; k < n; k++) {
                    const [apk, aqk] = [at(a, p, k), at(a, q, k)]
                    ;(a[p] as number[])[k] = c * apk - s * aqk
                    ;(a[q] as number[])[k] = s * apk + c * aqk
                    const [vkp, vkq] = [at(v, k, p), at(v, k, q)]
                    ;(v[k] as number[])[p] = c * vkp - s * vkq
                    ;(v[k] as number[])[q] = s * vkp + c * vkq
                }
            }
        }
    }
    const order = a.map((_, i) => i).sort((i, j) => at(a, j, j) - at(a, i, i))
    return { values: order.map((i) => at(a, i, i)), vectors: v.map((row) => order.map((i) => row[i] as number)) }
}

export function centroid(points: ArrayLike<number>): Point {
    const sum: Point = [0, 0, 0]
    const n = points.length / 3
    for (let i = 0; i < points.length; i++) sum[i % 3] = (sum[i % 3] as number) + (points[i] as number)
    return n > 0 ? [sum[0] / n, sum[1] / n, sum[2] / n] : sum
}

/** The placement that lays `moving` over `still`, two lists of matching points (Horn's quaternion), and how far off they stay. */
export function superpose(moving: ArrayLike<number>, still: ArrayLike<number>): { placement: number[]; error: number } {
    const n = Math.min(moving.length, still.length) / 3
    const from = centroid(moving)
    const to = centroid(still)
    const s = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    let size = 0
    for (let i = 0; i < n; i++) {
        for (let r = 0; r < 3; r++) {
            const a = (moving[i * 3 + r] as number) - (from[r] as number)
            const b = (still[i * 3 + r] as number) - (to[r] as number)
            size += a * a + b * b
            for (let c = 0; c < 3; c++) (s[r] as number[])[c] = ((s[r] as number[])[c] as number) + a * ((still[i * 3 + c] as number) - (to[c] as number))
        }
    }
    const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = s as [Point, Point, Point]
    const { values, vectors } = eigen([
        [xx + yy + zz, yz - zy, zx - xz, xy - yx],
        [yz - zy, xx - yy - zz, xy + yx, zx + xz],
        [zx - xz, xy + yx, yy - xx - zz, yz + zy],
        [xy - yx, zx + xz, yz + zy, zz - xx - yy],
    ])
    const [w, x, y, z] = vectors.map((row) => row[0]) as [number, number, number, number]
    const turn = [
        1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
        2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
    ]
    const placement: number[] = []
    for (let r = 0; r < 3; r++) {
        const row = turn.slice(r * 3, r * 3 + 3) as Point
        placement.push(...row, (to[r] as number) - row[0] * from[0] - row[1] * from[1] - row[2] * from[2])
    }
    return { placement, error: n > 0 ? Math.sqrt(Math.max(0, size - 2 * (values[0] as number)) / n) : Infinity }
}

/** The turn that lays points down flat: longest across, thinnest towards the viewer, about their middle. */
export function layFlat(points: ArrayLike<number>): number[] {
    const middle = centroid(points)
    const spread = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    for (let i = 0; i < points.length; i += 3) {
        for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
            (spread[r] as number[])[c] = ((spread[r] as number[])[c] as number) + ((points[i + r] as number) - (middle[r] as number)) * ((points[i + c] as number) - (middle[c] as number))
        }
    }
    const { vectors } = eigen(spread)
    const axis = (k: number): Point => vectors.map((row) => row[k]) as Point
    const x = axis(0)
    const y = axis(1)
    // The third is worked out from the other two: an odd number of flips would mirror the molecule.
    const z: Point = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]
    return [x, y, z].flatMap((row) => [...row, -(row[0] * middle[0] + row[1] * middle[1] + row[2] * middle[2])])
}
