import { solveLinear } from "../stage3d/mask-geometry";
import { normalsOf, type Mesh } from "./mesh";

/** `fine` moved as `before` was moved to become `after`: along `before`'s normals, a mean of what its vertices near by did. `reach` is about how far apart those are. */
export function carried(fine: Mesh, before: Mesh, after: Mesh, reach: number): Mesh {
    const normal = normalsOf(before), n = before.at.length / 3, grid = new Map<string, number[]>(), cell = 2 * reach, by = new Float64Array(n), at = fine.at.slice(), out = normalsOf(fine);
    const key = (x: number, y: number, z: number) => `${x} ${y} ${z}`;
    for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) by[i] += (after.at[i * 3 + c] - before.at[i * 3 + c]) * normal[i * 3 + c];
        const k = key(Math.floor(before.at[i * 3] / cell), Math.floor(before.at[i * 3 + 1] / cell), Math.floor(before.at[i * 3 + 2] / cell)), list = grid.get(k);
        if (list) list.push(i); else grid.set(k, [i]);
    }
    for (let p = 0; p < at.length; p += 3) {
        const [x, y, z] = [fine.at[p], fine.at[p + 1], fine.at[p + 2]], a = Math.floor(x / cell), b = Math.floor(y / cell), c = Math.floor(z / cell);
        let sum = 0, all = 0, dx = 0, dy = 0, dz = 0;
        for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (let k = c - 1; k <= c + 1; k++) for (const q of grid.get(key(i, j, k)) ?? []) {
            const near = ((before.at[q * 3] - x) ** 2 + (before.at[q * 3 + 1] - y) ** 2 + (before.at[q * 3 + 2] - z) ** 2) / (reach * reach);
            // What faces another way is another side of a thin part.
            const same = normal[q * 3] * out[p] + normal[q * 3 + 1] * out[p + 1] + normal[q * 3 + 2] * out[p + 2];
            if (near > 4 || same < 0) continue;
            const w = Math.exp(-2 * near) * same;
            sum += w; dx += w * by[q] * normal[q * 3]; dy += w * by[q] * normal[q * 3 + 1]; dz += w * by[q] * normal[q * 3 + 2];
            all += w * by[q];
        }
        if (sum > 1e-6 && all !== 0) { at[p] += dx / sum; at[p + 1] += dy / sum; at[p + 2] += dz / sum; }
    }
    return { at, index: fine.index };
}

/** `mesh` shifted, turned and stretched as one to where the outlines are: `pulls` says how far each vertex on the rim is from them, along its normal. Bending is left to what comes after. */
export function placed(mesh: Mesh, middle: readonly number[], size: number, times: number, pulls: (mesh: Mesh, normal: Float64Array) => { pull: Float64Array; weight: Float64Array }): Mesh {
    const at = mesh.at.slice(), n = at.length / 3;
    for (let round = 0; round < times; round++) {
        const now = { at, index: mesh.index }, normal = normalsOf(now), { pull, weight } = pulls(now, normal), rows: { row: number[]; pull: number }[] = [];
        for (let i = 0; i < n; i++) {
            if (!weight[i]) continue;
            const row: number[] = [];
            for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) row.push(normal[i * 3 + r] * (c < 3 ? (at[i * 3 + c] - middle[c]) / size : 1));
            rows.push({ row, pull: pull[i] / size });
        }
        if (rows.length < 40) break;
        const middling = rows.map((r) => Math.abs(r.pull)).sort((a, b) => a - b)[rows.length >> 1] + 1e-3, A = Array.from({ length: 12 }, () => new Array<number>(12).fill(0)), b = new Array<number>(12).fill(0);
        for (const { row, pull: by } of rows) {
            // A part the start lacks or has too much is not to drag the rest along.
            const w = 1 / (1 + (by / (3 * middling)) ** 2) / rows.length;
            for (let r = 0; r < 12; r++) { for (let c = 0; c < 12; c++) A[r][c] += w * row[r] * row[c]; b[r] += w * row[r] * by; }
        }
        // What the outlines don't settle stays: a stretch or shear sooner than a shift.
        for (let r = 0; r < 12; r++) A[r][r] += r % 4 === 3 ? 1e-5 : 1e-3;
        const by = solveLinear(A, b);
        if (!by) break;
        for (let i = 0; i < n; i++) {
            const p = [0, 1, 2].map((c) => (at[i * 3 + c] - middle[c]) / size);
            for (let r = 0; r < 3; r++) at[i * 3 + r] += size * (by[r * 4] * p[0] + by[r * 4 + 1] * p[1] + by[r * 4 + 2] * p[2] + by[r * 4 + 3]);
        }
    }
    return { at, index: mesh.index };
}
