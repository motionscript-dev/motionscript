import { matrixOf, type Lens } from "./lens";
import type { Mesh } from "./mesh";

/** What a photo's camera sees of a mesh. */
export interface Sight {
    width: number;
    height: number;
    /** How deep before the lens, `Infinity` where nothing is. */
    depth: Float32Array;
    /** Which triangle, or -1. */
    face: Int32Array;
}

/** x, y and depth of every vertex. */
export function seen(at: Float64Array, lens: Lens): Float64Array {
    const m = matrixOf(lens), out = new Float64Array(at.length);
    for (let p = 0; p < at.length; p += 3) {
        const x = at[p], y = at[p + 1], z = at[p + 2], w = m[8] * x + m[9] * y + m[10] * z + m[11];
        out[p] = (m[0] * x + m[1] * y + m[2] * z + m[3]) / w;
        out[p + 1] = (m[4] * x + m[5] * y + m[6] * z + m[7]) / w;
        out[p + 2] = w;
    }
    return out;
}

export function sightOf(mesh: Mesh, lens: Lens, points = seen(mesh.at, lens)): Sight {
    const { width, height } = lens, { index } = mesh, depth = new Float32Array(width * height).fill(Infinity), face = new Int32Array(width * height).fill(-1);
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
        const ax = points[a], ay = points[a + 1], bx = points[b], by = points[b + 1], cx = points[c], cy = points[c + 1];
        if (!(points[a + 2] > 0 && points[b + 2] > 0 && points[c + 2] > 0)) continue;
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (area === 0) continue;
        const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), x1 = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
        const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), y1 = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
        if (x0 > x1 || y0 > y1) continue;
        const ia = 1 / points[a + 2], ib = 1 / points[b + 2], ic = 1 / points[c + 2], k = 1 / area;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const px = x + 0.5, py = y + 0.5;
                const u = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) * k, v = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * k;
                if (u < 0 || v < 0 || u + v > 1) continue;
                const d = 1 / (ia + u * (ib - ia) + v * (ic - ia)), i = y * width + x;
                if (d < depth[i]) { depth[i] = d; face[i] = t / 3; }
            }
        }
    }
    return { width, height, depth, face };
}
