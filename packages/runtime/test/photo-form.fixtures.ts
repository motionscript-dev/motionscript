import type { FormPhoto } from "../src/photo-form/form";
import type { Lens } from "../src/photo-form/lens";
import { normalsOf, type Mesh } from "../src/photo-form/mesh";
import { sightOf } from "../src/photo-form/raster";
import { surfaceOf, volumeOf } from "../src/photo-form/volume";

/** Numbers that look random and are the same each time, -0.5 to 0.5. */
export function dice(seed = 7): () => number {
    let s = seed;
    return () => (s = (s * 16807) % 2147483647) / 2147483647 - 0.5;
}

/** A camera 4 units from `at`, turned by `turn` around it and `down` from above, in radians. */
export function lensAt(turn: number, down = 0, { width = 400, height = 500, focal = 900, at: middle = [0, 0, 0] as readonly number[] } = {}): Lens {
    const f = [-Math.sin(turn) * Math.cos(down), -Math.sin(down), -Math.cos(turn) * Math.cos(down)], r = [Math.cos(turn), 0, -Math.sin(turn)];
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]], three = (v: number[]) => v as [number, number, number];
    return { width, height, eye: three(f.map((v, c) => middle[c] - 4 * v)), forward: three(f), right: three(r), up: three(u), focal, cx: width / 2, cy: height / 2 };
}

/** A stone with lumps and dents, about 1.6 high. How far it reaches from its middle, by direction. */
export const reachOfStone = (x: number, y: number, z: number): number => {
    const l = Math.hypot(x, y, z) || 1, a = x / l, b = y / l, c = z / l;
    return 0.62 + 0.18 * b * b + 0.05 * Math.sin(5 * a + 2 * b) + 0.04 * Math.cos(6 * b - 3 * c) + 0.03 * Math.sin(9 * c + 4 * a);
};

/** A head: nose with a level underside, eyes in their sockets, a mouth, locks of hair. */
export const reachOfHead = (x: number, y: number, z: number): number => {
    const l = Math.hypot(x, y, z) || 1, up = Math.asin(y / l), side = Math.atan2(x, z), bump = (u: number, v: number, w: number, h: number) => Math.exp(-(((side - u) / w) ** 2) - ((up - v) / h) ** 2);
    const down = (0.2 - up) / 0.42, nose = down > 0 ? Math.min(down, Math.max(0, (1.12 - down) / 0.12)) * 0.15 * Math.exp(-((side / (0.07 + 0.05 * down)) ** 4)) : 0;
    const eye = (u: number) => 0.035 * bump(u, 0.17, 0.11, 0.06) - 0.06 * bump(u, 0.17, 0.2, 0.12);
    const mouth = 0.03 * bump(0, -0.42, 0.22, 0.09) - 0.03 * bump(0, -0.42, 0.2, 0.018), rim = 0.5 + 0.12 * Math.cos(side * 2), hair = Math.max(0, Math.min(1, (up - rim) / 0.06));
    return 0.6 + 0.1 * (y / l) ** 2 - 0.05 * (x / l) ** 2 + nose + eye(0.34) + eye(-0.34) + mouth + hair * (0.03 + 0.018 * Math.sin(13 * side + 3 * Math.sin(8 * up)) * Math.sin(17 * up + 2 * side));
};

export function shaped(reach: (x: number, y: number, z: number) => number, cell = 0.02): Mesh {
    const v = volumeOf([-1, -1, -1], [1, 1, 1], cell);
    for (let k = 0, i = 0; k < v.nz; k++) for (let j = 0; j < v.ny; j++) for (let l = 0; l < v.nx; l++, i++) {
        const p = [l, j, k].map((s, c) => v.origin[c] + s * cell);
        v.data[i] = Math.max(0, Math.min(1, 0.5 + (reach(p[0], p[1], p[2]) - Math.hypot(...p)) / cell));
    }
    return surfaceOf(v);
}

/** Noise in space between 0 and 1, `size` large. */
function speckle(x: number, y: number, z: number, size: number): number {
    const u = [x, y, z].map((v) => v / size + 1000), i = u.map(Math.floor), f = u.map((v, c) => { const t = v - i[c]; return t * t * (3 - 2 * t); });
    let sum = 0;
    for (let k = 0; k < 8; k++) {
        const c = [k & 1, (k >> 1) & 1, k >> 2], h = Math.sin((i[0] + c[0]) * 127.1 + (i[1] + c[1]) * 311.7 + (i[2] + c[2]) * 74.7) * 43758.5453;
        sum += (h - Math.floor(h)) * c.reduce((s, v, q) => s * (v ? f[q] : 1 - f[q]), 1);
    }
    return sum;
}

/** Photos of a mesh in a speckled stone, lit from the upper left. `marble` has little of a pattern, and its light stays with the camera as if the thing were turned. */
export function photosOf(mesh: Mesh, lenses: readonly Lens[], { marble = false } = {}): FormPhoto[] {
    const normal = normalsOf(mesh), { index } = mesh, roll = dice(11), way = [-0.5, 0.6, 0.62];
    return lenses.map((lens, v) => {
        const turn = Math.atan2(-lens.forward[0], -lens.forward[2]), lamp = lensAt(turn - 0.68, 0.64, { width: 900, height: 900, focal: 2000 }), lit = marble ? sightOf(mesh, lamp).depth : [];
        const { width, height } = lens, { face, depth } = sightOf(mesh, lens), n = width * height, rgba = new Uint8Array(n * 4), gray = new Float32Array(n), inside = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const f = face[i];
            let shade = 0.05;
            if (f >= 0) {
                const a = ((i % width) + 0.5 - lens.cx) / lens.focal, b = (lens.cy - Math.floor(i / width) - 0.5) / lens.focal;
                const p = [0, 1, 2].map((c) => lens.eye[c] + (lens.forward[c] + lens.right[c] * a + lens.up[c] * b) * depth[i]);
                const m = [0, 1, 2].map((c) => [0, 1, 2].reduce((s, k) => s + normal[index[f * 3 + k] * 3 + c], 0)), long = Math.hypot(...m);
                const seen = () => {
                    const d = p.map((q, c) => q - lamp.eye[c]), w = d.reduce((s, q, c) => s + q * lamp.forward[c], 0);
                    const u = Math.floor(lamp.cx + (lamp.focal * d.reduce((s, q, c) => s + q * lamp.right[c], 0)) / w), o = Math.floor(lamp.cy - (lamp.focal * d.reduce((s, q, c) => s + q * lamp.up[c], 0)) / w);
                    return w < lit[o * lamp.width + u] + 0.012 ? 1 : 0.15;
                };
                const light = 0.25 + 0.7 * (marble ? seen() : 1) * Math.max(0, [0, 1, 2].reduce((s, c) => s + m[c] * (marble ? way[0] * lens.right[c] + way[1] * lens.up[c] - way[2] * lens.forward[c] : way[c]), 0) / long);
                shade = light * (marble ? 0.55 + 0.12 * speckle(p[0], p[1], p[2], 0.15) + 0.06 * speckle(p[0], p[1], p[2], 0.012) + 0.015 * roll() : 0.35 + 0.35 * speckle(p[0], p[1], p[2], 0.05) + 0.3 * speckle(p[0], p[1], p[2], 0.02));
                inside[i] = 1;
            }
            const byte = 255 * shade ** (1 / 2.2);
            rgba.set([byte, byte, byte, 255], i * 4);
            gray[i] = byte;
        }
        return { name: `p${v}`, lens, rgba, gray: { width, height, data: gray }, inside: { width, height, data: inside }, hidden: null };
    });
}

/** How far a surface is from a form known by its reach, in pixels, over what faces `turn`: half of it is within the first number, nearly all (95 %) within the second. */
export function offBy(mesh: Mesh, reach: (x: number, y: number, z: number) => number, turn: number, pixel: number): { half: number; most: number } {
    const off: number[] = [];
    for (let i = 0; i < mesh.at.length; i += 3) {
        const [x, y, z] = mesh.at.subarray(i, i + 3), long = Math.hypot(x, y, z);
        if ((x * Math.sin(turn) + z * Math.cos(turn)) / long > 0.6) off.push(Math.abs(long - reach(x, y, z)) / pixel);
    }
    off.sort((a, b) => a - b);
    return { half: off[off.length >> 1], most: off[Math.floor(off.length * 0.95)] };
}
