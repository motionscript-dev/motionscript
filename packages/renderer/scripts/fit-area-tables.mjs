// Makes `crates/render3d/src/area.bin`: how a soft box shows in a surface, as linearly transformed cosines (Heitz et al. 2016)
// fitted here to our own highlight: GGX with Smith's correlated shadowing, as `shaders/mesh/brdf.wgsl` has it.
//
//     node scripts/fit-area-tables.mjs           fits and writes them, in some minutes
//     node scripts/fit-area-tables.mjs --check   says how far off what is written is, between its own points too
//
// Three tables over roughness and √(1 - n·v). `area.wgsl` turns a point of the first or the second into the transform and
// multiplies with the third:
//   1. a, b, c, d of the rows  a cosθ e + α b r,  c y,  α (d e + cosθ r)  where r is the mirrored view, y the way across and e
//      the third axis. At a mirror's limit these are GGX itself with a = c = ½, so little changes from point to point, and
//      few points do.
//   2. the same for a surface with an F0 of 0.04, as nearly all but metal has: with Fresnel, its light lies nearer to the
//      surface at a flat angle.
//   3. the whole light of each, over how much of the fitted lobe is above the surface.
// Fitted is what counts in a picture: how much of the highlight's light is inside panels of many sizes, on it and beside it.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SIZE = 32;
const FILE = fileURLToPath(new URL("../crates/render3d/src/area.bin", import.meta.url));
/** As near as a view gets to the surface's own plane. */
const GRAZING = 0.01;
const PLASTIC = 0.04;
const SAMPLES = 1 << 15;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a) => a.map((x) => x / Math.hypot(...a));
const apply = (rows, x) => rows.map((row) => dot(row, x));

const DISK = Array.from({ length: SAMPLES }, (_, i) => {
    let [turn, bit] = [0, 0.5];
    for (let k = i; k > 0; k >>= 1, bit /= 2) if (k & 1) turn += bit;
    return [(i + 0.5) / SAMPLES, 2 * Math.PI * turn];
});

/** Directions light comes from, each with its share of the highlight, for a view at `cos` to the normal: of a surface that sends all on, and of one with an F0 of `PLASTIC`. */
function highlight(alpha, cos) {
    const v = [Math.sqrt(1 - cos * cos), 0, cos];
    const a2 = alpha * alpha;
    const smith = (x) => Math.sqrt(a2 + (1 - a2) * x * x);
    const out = [{ ways: [], shares: [], whole: 0 }, { ways: [], shares: [], whole: 0 }];
    for (const [u, turn] of DISK) {
        const slope = alpha * Math.sqrt(u / (1 - u));
        const h = normalize([slope * Math.cos(turn), slope * Math.sin(turn), 1]);
        const vh = dot(v, h);
        const l = h.map((x, i) => 2 * vh * x - v[i]);
        if (vh <= 0 || l[2] <= 0) continue;
        // D cancels against how often its normals are drawn.
        const share = ((0.5 / (l[2] * smith(cos) + cos * smith(l[2]))) * l[2] * 4 * vh) / h[2] / SAMPLES;
        const fresnel = 2 ** ((-5.55473 * vh - 6.98316) * vh);
        out.forEach((lobe, i) => {
            lobe.ways.push(l);
            lobe.shares.push(i === 0 ? share : share * (PLASTIC + (1 - PLASTIC) * fresnel));
            lobe.whole += lobe.shares.at(-1);
        });
    }
    return out;
}

/** Panels around the mirrored view: on it, beside it and across it, from small to all around. */
function panels(alpha, cos) {
    const sin = Math.sqrt(1 - cos * cos);
    const [r, e] = [[-sin, 0, cos], [cos, 0, sin]];
    return [0.15, 0.4, 1, 2.5, 6].flatMap((size) => {
        const step = Math.min(0.5 * Math.max(size, 2 * alpha), 0.9);
        return [[0, 0], [-1, 0], [1, 0], [2.2, 0], [0, 1], [0, 2.2], [1, 1]].map(([x, y]) => {
            const [tx, ty] = [Math.tan(Math.min(x * step, 1.3)), Math.tan(Math.min(y * step, 1.3))];
            const middle = normalize(r.map((c, i) => c + tx * e[i] + (i === 1 ? ty : 0)));
            const across = normalize(cross([0, 1, 1e-4], middle));
            const up = cross(middle, across);
            return [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([i, j]) => middle.map((c, k) => c + (size / 2) * (i * across[k] + j * up[k])));
        });
    });
}

/** What of a corner loop is above a plane through the middle. */
function above(corners) {
    const out = [];
    corners.forEach((p, i) => {
        const q = corners[(i + 1) % corners.length];
        if (p[2] > 0) out.push(p);
        if (p[2] > 0 !== q[2] > 0) out.push(p.map((x, k) => x + (p[2] / (p[2] - q[2])) * (q[k] - x)));
    });
    return out;
}

/** How much of a cosine lobe about z is inside corners seen from its middle. */
function cosine(corners) {
    const on = above(corners).map(normalize);
    let sum = 0;
    on.forEach((p, i) => {
        const q = on[(i + 1) % on.length];
        const c = cross(p, q);
        const sin = Math.hypot(...c);
        if (sin > 1e-12) sum += (Math.atan2(sin, dot(p, q)) / sin) * c[2];
    });
    return Math.abs(sum) / (2 * Math.PI);
}

function transform([a, b, c, d], alpha, cos) {
    const sin = Math.sqrt(1 - cos * cos);
    return [
        [a * cos * cos - alpha * b * sin, 0, a * cos * sin + alpha * b * cos],
        [0, c, 0],
        [alpha * (d * cos - cos * sin), 0, alpha * (d * sin + cos * cos)],
    ];
}

/** How much of the lobe is above the surface: its cosine lobe cut by the plane the surface becomes. */
function raised(m) {
    const n = normalize([cross(m[1], m[2])[2], cross(m[2], m[0])[2], cross(m[0], m[1])[2]]);
    return (1 + n[2]) / 2;
}

const seen = (m, corners) => cosine(above(corners).map((p) => apply(m, p))) / raised(m);

/** How much of the highlight is inside each panel, by counting. */
function counted({ ways, shares, whole }, quads) {
    const sides = quads.map((quad) => {
        const middle = quad.reduce((s, p) => s.map((x, i) => x + p[i]), [0, 0, 0]);
        return quad.map((p, i) => cross(p, quad[(i + 1) % 4])).map((n) => (dot(n, middle) < 0 ? n.map((x) => -x) : n));
    });
    return sides.map((planes) => {
        let sum = 0;
        ways.forEach((l, i) => {
            if (planes.every((n) => dot(n, l) > 0)) sum += shares[i];
        });
        return sum / whole;
    });
}

/** Nelder and Mead's downhill walk. */
function lowest(error, from, step) {
    let points = [from, ...from.map((_, i) => from.map((x, k) => (k === i ? x + step : x)))].map((x) => ({ x, e: error(x) }));
    const n = from.length;
    for (let turn = 0; turn < 400; turn++) {
        points.sort((a, b) => a.e - b.e);
        if (points[n].e - points[0].e <= 1e-7 * points[0].e) break;
        const middle = from.map((_, k) => points.slice(0, n).reduce((s, p) => s + p.x[k] / n, 0));
        const at = (t) => {
            const x = middle.map((c, k) => c + t * (points[n].x[k] - c));
            return { x, e: error(x) };
        };
        const over = at(-1);
        if (over.e < points[0].e) {
            const far = at(-2);
            points[n] = far.e < over.e ? far : over;
        } else if (over.e < points[n - 1].e) {
            points[n] = over;
        } else {
            const near = at(0.5);
            if (near.e < points[n].e) points[n] = near;
            else points = points.map((p, i) => (i === 0 ? p : ((x) => ({ x, e: error(x) }))(p.x.map((c, k) => (c + points[0].x[k]) / 2))));
        }
    }
    return points.reduce((a, b) => (b.e < a.e ? b : a));
}

function fit(alpha, cos, light, starts) {
    const quads = panels(alpha, cos);
    const truth = counted(light, quads);
    const near = starts[0];
    const upright = cos > 1 - 1e-9;
    const whole = (x) => (upright ? [x[0], 0, x[0], 0] : x);
    const error = (x) => {
        const all = whole(x);
        if (all[0] <= 0 || all[2] <= 0) return 1e9;
        const m = transform(all, alpha, cos);
        if (dot(cross(m[0], m[1]), m[2]) <= 0) return 1e9;
        // Where nothing tells two fits apart, the one like its neighbour.
        const strays = all.reduce((s, c, i) => s + (c - near[i]) ** 2, 0) * 1e-8;
        return quads.reduce((s, quad, i) => s + (seen(m, quad) - truth[i]) ** 2, 0) / quads.length + strays;
    };
    const best = starts.map((start) => lowest(error, upright ? [start[0]] : start, 0.05)).reduce((a, b) => (b.e < a.e ? b : a));
    return whole(best.x);
}

const cosOf = (y) => Math.max(1 - (y / (SIZE - 1)) ** 2, GRAZING);
const alphaOf = (x) => Math.max(x / (SIZE - 1), 0.0525) ** 2;

function make() {
    const tables = [0, 1, 2].map(() => new Float64Array(SIZE * SIZE * 4));
    const rows = [null, null];
    for (let x = 0; x < SIZE; x++) {
        const alpha = alphaOf(x);
        const columns = [[], []];
        for (let y = 0; y < SIZE; y++) {
            const cos = cosOf(y);
            const at = (y * SIZE + x) * 4;
            highlight(alpha, cos).forEach((light, i) => {
                const starts = [columns[i][y - 1], rows[i]?.[y], columns[0][y], [0.5, 0, 0.5, 0.5 * (1 - cos * cos)]].filter(Boolean);
                const found = fit(alpha, cos, light, starts);
                columns[i].push(found);
                tables[i].set(found, at);
                tables[2][at + i] = light.whole / raised(transform(found, alpha, cos));
            });
        }
        columns.forEach((column, i) => (rows[i] = column));
        process.stderr.write(`\r${x + 1}/${SIZE}`);
    }
    process.stderr.write("\n");
    writeFileSync(FILE, Buffer.from(new Float16Array(tables.flatMap((t) => [...t])).buffer));
}

/** A table's value between its points, as the sampler reads it. */
function read(table, x, y) {
    const [i, j] = [Math.min(Math.floor(x), SIZE - 2), Math.min(Math.floor(y), SIZE - 2)];
    const [s, t] = [x - i, y - j];
    return [0, 1, 2, 3].map((k) => {
        const at = (a, b) => table[((j + b) * SIZE + i + a) * 4 + k];
        return (at(0, 0) * (1 - s) + at(1, 0) * s) * (1 - t) + (at(0, 1) * (1 - s) + at(1, 1) * s) * t;
    });
}

function check() {
    const bytes = readFileSync(FILE);
    const all = new Float16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    const [metal, plastic, size] = [0, 1, 2].map((i) => all.subarray(i * SIZE * SIZE * 4, (i + 1) * SIZE * SIZE * 4));
    console.log("How far off, in % of the whole highlight: the mean square over all panels, and the worst");
    for (const f0 of [1, 0.6, 0.08, 0.04]) for (const degrees of [0, 30, 50, 65, 75, 80, 85]) {
        const cells = [0.0525, 0.08, 0.13, 0.21, 0.33, 0.47, 0.61, 0.77, 0.9, 1].map((roughness) => {
            const cos = Math.cos((degrees * Math.PI) / 180);
            const alpha = roughness * roughness;
            const at = [roughness * (SIZE - 1), Math.sqrt(1 - cos) * (SIZE - 1)];
            const [all, less] = read(size, ...at);
            // As the shader has it: one lobe between the two, by what each sends.
            const between = (f0 - PLASTIC) / (1 - PLASTIC);
            const sent = between * all + (1 - between) * less;
            const share = ((1 - between) * less) / sent;
            const other = read(plastic, ...at);
            const m = transform(read(metal, ...at).map((v, i) => v + (other[i] - v) * share), alpha, cos);
            const lights = highlight(alpha, cos);
            const quads = panels(alpha, cos);
            const [one, two] = lights.map((light) => counted(light, quads).map((v) => v * light.whole));
            const whole = between * lights[0].whole + (1 - between) * lights[1].whole;
            const off = quads.map((quad, i) => (cosine(above(quad).map((p) => apply(m, p))) * sent - between * one[i] - (1 - between) * two[i]) / whole);
            return `${(100 * Math.sqrt(off.reduce((s, x) => s + x * x, 0) / off.length)).toFixed(1)}/${(100 * Math.max(...off.map(Math.abs))).toFixed(1)}`;
        });
        console.log(`F0 ${f0}`.padEnd(8), `${degrees}°`.padEnd(5), cells.map((c) => c.padStart(9)).join(""));
    }
}

if (process.argv.includes("--check")) check();
else make();
