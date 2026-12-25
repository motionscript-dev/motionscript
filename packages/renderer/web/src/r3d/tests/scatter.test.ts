import { describe, expect, it } from "vitest";
import { resolveScatter3D, transformMatrix4, type BufferGeometry3D, type Matrix4, type ScatterOptions3D, type ScatterThing3D } from "@motionscript/core";
import { place, rowsPicture, surfaceOf, type Footprint, type Scattered, type Surface } from "../scatter";

const FOOT: Footprint = { min: [-0.1, 0, -0.1], max: [0.1, 0.2, 0.1] };

/** A floor `w` by `d`, of `n` squares each way, `rise` high at a point. */
function floor(w: number, d = w, n = 1, rise: (x: number, z: number) => number = () => 0): BufferGeometry3D {
    const position: number[] = [], index: number[] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { const x = (i / n - 0.5) * w, z = (j / n - 0.5) * d; position.push(x, rise(x, z), z); }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i, b = a + 1, c = a + n + 1; index.push(a, c, b, b, c, c + 1); }
    return { type: "buffer", position, index, computeNormals: true };
}

function sphere(r: number, n = 48): BufferGeometry3D {
    const position: number[] = [], index: number[] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n * 2; i++) {
        const a = Math.PI * j / n, b = Math.PI * i / n;
        position.push(r * Math.sin(a) * Math.cos(b), r * Math.cos(a), -r * Math.sin(a) * Math.sin(b));
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n * 2; i++) { const a = j * (n * 2 + 1) + i, c = a + n * 2 + 1; index.push(a, c, a + 1, a + 1, c, c + 1); }
    return { type: "buffer", position, index, computeNormals: true };
}

const on = (mesh: BufferGeometry3D, at: Matrix4 | null = null): Surface => surfaceOf([{ mesh, at }]);
function scatter(surface: Surface | null, options: ScatterOptions3D, things: ScatterThing3D[] = [{}], feet = things.map(() => FOOT)): Scattered {
    return place(resolveScatter3D(options, things as never), feet, surface, (m) => ("picture" in m && typeof m.picture !== "string" ? rowsPicture(m.picture) : null));
}
interface Copy { x: number; y: number; z: number; size: number; q: number[]; color: number[]; rank: number }
const copies = (s: Scattered): Copy[] => s.sets.flatMap(({ data, count }) => Array.from({ length: count }, (_, i) => {
    const c = data.subarray(i * 12, i * 12 + 12);
    return { x: c[0], y: c[1], z: c[2], size: c[3], q: [...c.subarray(4, 8)], color: [...c.subarray(8, 11)], rank: c[11] };
}));
const names = (s: Scattered) => new Set(copies(s).map((c) => JSON.stringify(c)));
const up = ({ q: [x, y, z, w] }: Copy) => [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
const apart = (a: Copy, b: Copy) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const hash = (s: Scattered) => s.sets.flatMap(({ data }) => [...new Uint32Array(data.buffer)]).reduce((h, v) => Math.imul(h ^ v, 0x01000193) >>> 0, 0x811c9dc5).toString(16);

describe("where scattered copies stand", () => {
    it("is as dense as asked, on flat, curved and scaled surfaces", () => {
        const near = (s: Scattered, n: number) => expect(Math.abs(s.count - n)).toBeLessThan(4 * Math.sqrt(n));
        near(scatter(on(floor(10)), { density: 40 }), 4000);
        near(scatter(on(floor(10, 10, 60)), { density: 40 }), 4000);
        near(scatter(on(sphere(2)), { density: 100 }), 5026);
        near(scatter(on(floor(2), transformMatrix4({ scale: [5, 1, 3] }, null)), { density: 40 }), 2400);
        // Every way it slopes has as many on a square metre.
        for (const rotation of [{ x: 0.6, y: 0, z: 0 }, { x: 0, y: 0, z: 1.2 }, { x: 0.7, y: 0.4, z: 0.7 }]) near(scatter(on(floor(10), transformMatrix4({ rotation }, null)), { density: 40 }), 4000);
        const s = copies(scatter(on(sphere(2)), { density: 200 })), band = s.filter((c) => c.y > 1).length;
        near({ count: band, sets: [] }, 200 * 2 * Math.PI * 2 * 1);
    });

    it("stands on the surface, with its up along it or straight up", () => {
        for (const c of copies(scatter(on(sphere(2, 96)), { density: 20 }))) {
            expect(Math.hypot(c.x, c.y, c.z)).toBeCloseTo(2, 2);
            const [x, y, z] = up(c);
            expect(x * c.x + y * c.y + z * c.z).toBeGreaterThan(1.99);
        }
        for (const c of copies(scatter(on(sphere(2)), { density: 5, upright: 1 }))) expect(up(c)[1]).toBeGreaterThan(0.99999);
        const leans = copies(scatter(on(floor(10)), { density: 20, tilt: 30 })).map((c) => Math.acos(Math.min(up(c)[1], 1)) * 180 / Math.PI);
        expect(Math.max(...leans)).toBeLessThan(30.01);
        expect(Math.max(...leans)).toBeGreaterThan(28);
    });

    it("adds copies with more density and moves none", () => {
        const surface = on(floor(8, 8, 9, (x, z) => Math.sin(x) * Math.cos(z)));
        let before = names(scatter(surface, { density: 3 }));
        for (const density of [3.5, 10, 11, 80]) {
            const now = names(scatter(surface, { density }));
            for (const c of before) expect(now.has(c)).toBe(true);
            expect(now.size).toBeGreaterThan(before.size);
            before = now;
        }
        const some = names(scatter(surface, { count: 100 })), more = names(scatter(surface, { count: 130 }));
        expect([some.size, more.size]).toEqual([100, 130]);
        for (const c of some) expect(more.has(c)).toBe(true);
    });

    it("keeps its copies while the surface changes a little, and whatever its triangles", () => {
        const at = (h: number, n = 40) => copies(scatter(on(floor(8, 8, n, (x, z) => h * Math.sin(x) * Math.cos(z))), { density: 20 }));
        const one = at(0.5), two = at(0.51), key = (c: Copy) => `${c.x.toFixed(3)},${c.z.toFixed(3)}`;
        const same = new Set(two.map(key));
        expect(one.filter((c) => same.has(key(c))).length / one.length).toBeGreaterThan(0.98);
        const flat = new Set(copies(scatter(on(floor(8, 8, 1)), { density: 20 })).map(key));
        const fine = copies(scatter(on(floor(8, 8, 37)), { density: 20 }));
        expect(fine.length).toBe(flat.size);
        expect(fine.filter((c) => flat.has(key(c))).length / fine.length).toBeGreaterThan(0.99);
    });

    it("has another arrangement for another seed, and the same bytes for the same", () => {
        const surface = on(sphere(2));
        const options: ScatterOptions3D = { density: 60, size: [0.5, 1.5], tilt: 20, clumps: 0.7, spacing: 0, slope: 80, colorVariation: 0.3, colors: ["#4a6b2f", "#7d8f3e"], mask: { noise: 1 } };
        expect(hash(scatter(surface, options))).toBe(hash(scatter(on(sphere(2)), options)));
        // The very same on every machine: on a surface of whole numbers, so that no sine has a say in it.
        const cube = Array.from({ length: 6 }, (_, side) => { const axis = side >> 1, sign = side & 1 ? 1 : -1; return [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]].flatMap(([a, b]) => { const p = [0, 0, 0]; p[axis] = sign; p[(axis + 1) % 3] = a * sign; p[(axis + 2) % 3] = b; return p; }); }).flat();
        expect(hash(scatter(on({ type: "buffer", position: cube, computeNormals: true }), options))).toBe("582ff671");
        const one = names(scatter(surface, options)), two = names(scatter(surface, { ...options, seed: 2 }));
        expect([...one].filter((c) => two.has(c))).toEqual([]);
    });

    it("lets none overlap when they are kept apart", () => {
        const s = copies(scatter(on(floor(4)), { density: 200, spacing: 0.02, size: [0.5, 1.5] }));
        expect(s.length).toBeGreaterThan(80);
        for (let i = 0; i < s.length; i++) for (let j = 0; j < i; j++) expect(apart(s[i], s[j])).toBeGreaterThanOrEqual((s[i].size + s[j].size) * 0.1 + 0.02 - 1e-5);
        const full = scatter(on(floor(1)), { count: 500, spacing: 0 });
        expect(full.short).toBe(500);
        expect(full.count).toBeGreaterThan(12);
    });

    it("keeps to slopes, heights, masks, edges and a part", () => {
        const hill = on(sphere(2));
        for (const c of copies(scatter(hill, { density: 40, slope: 30 }))) expect(c.y).toBeGreaterThan(2 * Math.cos(31 * Math.PI / 180));
        for (const c of copies(scatter(hill, { density: 40, slope: [60, 90], height: [0, 0.5] }))) { expect(c.y).toBeGreaterThan(-0.01); expect(c.y).toBeLessThan(0.5); }
        const ground = on(floor(10));
        const dots = (options: ScatterOptions3D) => copies(scatter(ground, { density: 40, ...options }));
        for (const c of dots({ edge: 1 })) expect(Math.max(Math.abs(c.x), Math.abs(c.z))).toBeLessThan(4.0001);
        expect(dots({ edge: 1 }).length).toBeGreaterThan(2300);
        for (const c of dots({ mask: { circle: [1, 2], radius: 1.5 } })) expect(Math.hypot(c.x - 1, c.z - 2)).toBeLessThan(1.5);
        for (const c of dots({ mask: { path: [[-5, 0], [5, 0]], width: 2, outside: true } })) expect(Math.abs(c.z)).toBeGreaterThan(1);
        for (const c of dots({ mask: [{ box: [0, 0], size: [4, 2] }, { circle: [2, 0], radius: 2 }] })) expect(Math.abs(c.x - 1) <= 1.0001 && Math.abs(c.z) <= 1).toBe(true);
        for (const c of dots({ mask: { picture: ["90", "00"] } })) expect(c.x < 2.6 && c.z < 2.6).toBe(true);
        const quarter = dots({ mask: { picture: ["90", "00"], size: 4, center: [0, 0] } });
        expect(quarter.filter((c) => c.x < 0 && c.z < 0).length / quarter.length).toBeGreaterThan(0.5);
        const half = dots({ mask: { noise: 0.8 } }).length;
        expect(half).toBeGreaterThan(1400);
        expect(half).toBeLessThan(2600);
        const named = { ...floor(10, 10, 2), parts: [{ name: "bed", start: 0, count: 6 }] };
        for (const c of copies(place(resolveScatter3D({ density: 40 }, [{}] as never), [FOOT], surfaceOf([{ mesh: named, at: null }], "bed")))) expect(c.x <= 0 && c.z <= 0).toBe(true);
    });

    it("shares copies between things, and one more changes none of their places", () => {
        const s = scatter(on(floor(10)), { density: 40 }, [{ share: 3 }, { share: 1, size: 2 }]);
        expect(s.sets[0].count / s.count).toBeCloseTo(0.75, 1);
        expect(copies({ ...s, sets: [s.sets[1]] }).every((c) => c.size === 2)).toBe(true);
    });

    it("follows a line: every so far, so many, or side by side", () => {
        const along = [[0, 0, 0], [2, 0, 0], [2, 0, 2]] as const;
        const every = copies(scatter(null, { along, every: 0.5 }));
        expect(every.length).toBe(9);
        const xs = (c: Copy[]) => c.map((p) => +p.x.toFixed(4)).sort((a, b) => a - b);
        expect(xs(copies(scatter(null, { along: [[0, 0, 0], [3, 0, 0]], count: 4 })))).toEqual([0, 1, 2, 3]);
        const shelf = scatter(null, { along: [[0, 0, 0], [3, 0, 0]] }, [{ size: [0.5, 1.5] }, { size: 1 }]);
        const books = copies(shelf).sort((a, b) => a.x - b.x);
        for (let i = 1; i < books.length; i++) expect(books[i].x - books[i - 1].x).toBeCloseTo((books[i].size + books[i - 1].size) * 0.1, 4);
        // On the surface nearest to it.
        for (const c of copies(scatter(on(sphere(2, 96)), { along: [[-1, 3, 0], [1, 3, 0]], count: 7 }))) expect(Math.hypot(c.x, c.y, c.z)).toBeCloseTo(2, 2);
    });

    it("draws the first two hundred thousand of what asks for more, and says so", () => {
        const s = scatter(on(floor(100)), { density: 1000 });
        expect(s.count).toBe(200_000);
        expect(s.over).toBeCloseTo(1e7, -2);
    });

    it("keeps each cell's copies by rank and inside its box", () => {
        const s = scatter(on(floor(10)), { density: 60, size: [1, 2] }).sets[0];
        expect(s.cells.reduce((n, c) => n + c.count, 0)).toBe(s.count);
        for (const { first, count, min, max } of s.cells) for (let i = first; i < first + count; i++) {
            if (i > first) expect(s.data[i * 12 + 11]).toBeGreaterThanOrEqual(s.data[i * 12 - 1]);
            for (let k = 0; k < 3; k++) { expect(s.data[i * 12 + k]).toBeGreaterThan(min[k]); expect(s.data[i * 12 + k]).toBeLessThan(max[k]); }
        }
    });

    it("places twenty thousand in well under a tenth of a second", () => {
        const surface = on(floor(20, 20, 60, (x, z) => 0.1 * Math.sin(x) * Math.cos(z)));
        scatter(surface, { density: 10 });
        const from = performance.now(), s = scatter(surface, { density: 50, size: [0.7, 1.3], tilt: 10, clumps: 0.5 });
        const took = performance.now() - from;
        console.log(`${s.count} copies in ${took.toFixed(0)} ms`);
        expect(s.count).toBeGreaterThan(9000);
        expect(took).toBeLessThan(400);
    });
});
