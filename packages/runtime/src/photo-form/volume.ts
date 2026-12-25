import { largest, ringOf, smoothed, type Mesh } from "./mesh";

/** Numbers at the middles of cubes, x fastest, then y, then z. In a body: how much of the cube is in it, 0 to 1. */
export interface Volume {
    nx: number;
    ny: number;
    nz: number;
    /** The middle of the first one. */
    origin: [number, number, number];
    cell: number;
    data: Float32Array;
}

export function volumeOf(min: readonly number[], max: readonly number[], cell: number, rim = 4): Volume {
    const [nx, ny, nz] = [0, 1, 2].map((c) => Math.ceil((max[c] - min[c]) / cell) + 2 * rim + 1);
    return { nx, ny, nz, origin: [0, 1, 2].map((c) => min[c] - rim * cell) as [number, number, number], cell, data: new Float32Array(nx * ny * nz) };
}

export function boundsOf(at: ArrayLike<number>): { min: [number, number, number]; max: [number, number, number] } {
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let p = 0; p < at.length; p++) { const c = p % 3; if (at[p] < min[c]) min[c] = at[p]; if (at[p] > max[c]) max[c] = at[p]; }
    return { min, max };
}

/** How much of each cube is within a closed mesh, by lines along x: `fine` of them each way a cube. Where it runs through itself counts as within. */
export function filled({ at, index }: Mesh, into: Volume, fine = 2): Volume {
    const { nx, ny, nz, origin, cell, data } = into, step = cell / fine, y0 = origin[1] - cell / 2, z0 = origin[2] - cell / 2, x0 = origin[0] - cell / 2;
    const row = nx + 1, change = new Float32Array(row * ny * nz), share = 1 / (fine * fine);
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
        const ay = at[a + 1], az = at[a + 2], by = at[b + 1], bz = at[b + 2], cy = at[c + 1], cz = at[c + 2];
        const area = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        if (area === 0) continue;
        const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / step - 0.5)), j1 = Math.min(ny * fine - 1, Math.floor((Math.max(ay, by, cy) - y0) / step - 0.5));
        const k0 = Math.max(0, Math.ceil((Math.min(az, bz, cz) - z0) / step - 0.5)), k1 = Math.min(nz * fine - 1, Math.floor((Math.max(az, bz, cz) - z0) / step - 0.5));
        const way = area > 0 ? -share : share;
        for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) {
            // Off the grid by a hair, so that no line runs along an edge.
            const y = y0 + (j + 0.5) * step + cell * 1.1e-6, z = z0 + (k + 0.5) * step + cell * 1.7e-6;
            const u = ((y - ay) * (cz - az) - (z - az) * (cy - ay)) / area, v = ((by - ay) * (z - az) - (bz - az) * (y - ay)) / area;
            if (u < 0 || v < 0 || u + v > 1) continue;
            const x = (at[a] + u * (at[b] - at[a]) + v * (at[c] - at[a]) - x0) / cell, i = Math.min(nx - 1, Math.max(0, Math.floor(x))), f = Math.min(1, Math.max(0, x - i));
            const p = (Math.floor(k / fine) * ny + Math.floor(j / fine)) * row + i;
            change[p] += way * (1 - f);
            change[p + 1] += way * f;
        }
    }
    for (let r = 0, q = 0, p = 0; r < ny * nz; r++, p++) {
        let sum = 0;
        for (let i = 0; i < nx; i++, p++, q++) { sum += change[p]; data[q] = sum < 0 ? 0 : sum > 1 ? 1 : sum; }
    }
    return into;
}

/** Blurred by about `sigma` cubes. */
export function softened({ nx, ny, nz, data, ...rest }: Volume, sigma: number): Volume {
    const r = Math.ceil(2.5 * sigma), kernel = Array.from({ length: r + 1 }, (_, i) => Math.exp((-i * i) / (2 * sigma * sigma)));
    const all = kernel.reduce((s, v, i) => s + (i ? 2 * v : v), 0);
    let from: Float32Array = data, to: Float32Array = new Float32Array(data.length);
    const pass = (count: number, stride: number, starts: (work: (at: number) => void) => void) => {
        const line = new Float32Array(count + 2 * r);
        starts((at) => {
            let any = false;
            for (let i = 0; i < count; i++) { const v = from[at + i * stride]; line[i + r] = v; if (v !== 0) any = true; }
            if (!any) { for (let i = 0; i < count; i++) to[at + i * stride] = 0; return; }
            for (let i = 0; i < r; i++) { line[i] = line[r]; line[count + r + i] = line[count + r - 1]; }
            for (let i = 0; i < count; i++) {
                let sum = line[i + r] * kernel[0];
                for (let k = 1; k <= r; k++) sum += (line[i + r - k] + line[i + r + k]) * kernel[k];
                to[at + i * stride] = sum / all;
            }
        });
        if (from === data) { from = to; to = new Float32Array(data.length); } else [from, to] = [to, from];
    };
    pass(nx, 1, (work) => { for (let i = 0; i < ny * nz; i++) work(i * nx); });
    pass(ny, nx, (work) => { for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) work(k * nx * ny + i); });
    pass(nz, nx * ny, (work) => { for (let i = 0; i < nx * ny; i++) work(i); });
    return { nx, ny, nz, ...rest, data: from };
}

/** The surface where `data` passes through `level` (surface nets), closed; its largest piece. */
export function surfaceOf({ nx, ny, nz, origin, cell, data }: Volume, level = 0.5, smooth = 2, share = 1): Mesh {
    const at: number[] = [], index: number[] = [], plane = nx * ny, before = new Int32Array(plane).fill(-1), now = new Int32Array(plane).fill(-1);
    const corner = new Float64Array(8);
    let above = now, below = before;
    for (let k = 0; k < nz - 1; k++) {
        above.fill(-1);
        for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
            const p = k * plane + j * nx + i;
            let inside = 0;
            corner[0] = data[p] - level; corner[1] = data[p + 1] - level; corner[2] = data[p + nx] - level; corner[3] = data[p + nx + 1] - level;
            corner[4] = data[p + plane] - level; corner[5] = data[p + plane + 1] - level; corner[6] = data[p + plane + nx] - level; corner[7] = data[p + plane + nx + 1] - level;
            for (let c = 0; c < 8; c++) if (corner[c] > 0) inside |= 1 << c;
            if (inside === 0 || inside === 255) continue;
            let x = 0, y = 0, z = 0, n = 0;
            for (let c = 0; c < 8; c++) for (let axis = 1; axis <= 4; axis <<= 1) {
                const d = c | axis;
                if (d === c || corner[c] > 0 === corner[d] > 0) continue;
                const f = corner[c] / (corner[c] - corner[d]);
                x += (c & 1) + (axis === 1 ? f : 0); y += ((c >> 1) & 1) + (axis === 2 ? f : 0); z += ((c >> 2) & 1) + (axis === 4 ? f : 0); n++;
            }
            const v = at.length / 3;
            at.push(origin[0] + (i + x / n) * cell, origin[1] + (j + y / n) * cell, origin[2] + (k + z / n) * cell);
            above[j * nx + i] = v;
            const quad = (a: number, b: number, c: number, d: number, out: boolean) => {
                if (a < 0 || b < 0 || c < 0 || d < 0) return;
                if (out) index.push(a, c, b, a, d, c); else index.push(a, b, c, a, c, d);
            };
            const here = corner[0] > 0;
            // The edges from this cube's first corner, each with the four cubes around it.
            if (j > 0 && k > 0 && here !== corner[1] > 0) quad(below[(j - 1) * nx + i], below[j * nx + i], v, above[(j - 1) * nx + i], !here);
            if (i > 0 && k > 0 && here !== corner[2] > 0) quad(below[j * nx + i - 1], above[j * nx + i - 1], v, below[j * nx + i], !here);
            if (i > 0 && j > 0 && here !== corner[4] > 0) quad(above[(j - 1) * nx + i - 1], above[(j - 1) * nx + i], v, above[j * nx + i - 1], !here);
        }
        [above, below] = [below, above];
    }
    const mesh = largest({ at: Float64Array.from(at), index: Uint32Array.from(index) }, share);
    return smooth ? { at: smoothed(mesh.at, ringOf(mesh), smooth), index: mesh.index } : mesh;
}

/** Between the cubes' middles. */
export function within({ nx, ny, nz, origin, cell, data }: Volume, x: number, y: number, z: number): number {
    const u = (x - origin[0]) / cell, v = (y - origin[1]) / cell, w = (z - origin[2]) / cell, i = Math.floor(u), j = Math.floor(v), k = Math.floor(w);
    if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return 0;
    const a = u - i, b = v - j, c = w - k, p = (k * ny + j) * nx + i, s = nx * ny;
    const f = (q: number) => (data[q] * (1 - a) + data[q + 1] * a) * (1 - b) + (data[q + nx] * (1 - a) + data[q + nx + 1] * a) * b;
    return f(p) * (1 - c) + f(p + s) * c;
}
