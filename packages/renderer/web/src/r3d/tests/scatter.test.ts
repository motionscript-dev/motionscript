import { describe, expect, it } from "vitest";
import { resolveScatter3D, transformMatrix4, type BufferGeometry3D, type Matrix4, type ScatterMask3D, type ScatterOptions3D, type ScatterThing3D, type Transform3D } from "@motionscript/core";
import { place, rowsPicture, type Footprint, type Scattered } from "../scatter";
import { framed, nearestOn, surfaceOf, type Surface } from "../scatter-surface";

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

/** The least time `work` takes, in up to ten goes until one is `within`: what else a machine does only ever adds to it. */
const quickest = <T>(within: number, work: () => T): { made: T; took: number } => {
    let made!: T, took = Infinity;
    for (let i = 0; i < 10 && took >= within; i++) { const from = performance.now(); made = work(); took = Math.min(took, performance.now() - from); }
    return { made, took };
};

describe("where scattered copies stand", () => {
    it("is as dense as asked, on flat, curved and scaled surfaces", () => {
        const near = (s: Scattered, n: number) => expect(Math.abs(s.count - n)).toBeLessThan(4 * Math.sqrt(n));
        near(scatter(on(floor(10)), { density: 40 }), 4000);
        near(scatter(on(floor(10, 10, 60)), { density: 40 }), 4000);
        near(scatter(on(sphere(2)), { density: 100 }), 5026);
        near(scatter(on(floor(2), transformMatrix4({ scale: [5, 1, 3] }, null)), { density: 40 }), 2400);
        // Every way it slopes has as many on a square metre.
        for (const rotation of [{ x: 35, y: 0, z: 0 }, { x: 0, y: 0, z: 70 }, { x: 40, y: 25, z: 40 }, { x: 0, y: 0, z: 180 }]) near(scatter(on(floor(10), transformMatrix4({ rotation }, null)), { density: 40 }), 4000);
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
        expect(hash(scatter(on({ type: "buffer", position: cube, computeNormals: true }), options))).toBe("6713197f");
        const one = names(scatter(surface, options)), two = names(scatter(surface, { ...options, seed: 2 }));
        expect([...one].filter((c) => two.has(c))).toEqual([]);
    });

    it("lets none overlap when they are kept apart", () => {
        const s = copies(scatter(on(floor(4)), { density: 200, spacing: 0.02, size: [0.5, 1.5] }));
        expect(s.length).toBeGreaterThan(80);
        for (let i = 0; i < s.length; i++) for (let j = 0; j < i; j++) expect(apart(s[i], s[j])).toBeGreaterThanOrEqual((s[i].size + s[j].size) * 0.1 + 0.02 - 1e-5);
        // Round ones as near as they can be, and not as their boxes' corners would have it.
        const full = scatter(on(floor(1)), { count: 500, spacing: 0 }, [{}], [{ ...FOOT, wide: 0.1 }]);
        expect(full.short).toBe(500);
        expect(full.count).toBeGreaterThan(14);
        expect(scatter(on(floor(4)), { density: 1e6, spacing: 0 }).crowded).toBeGreaterThan(1e7);
    });

    it("lets no outline into another, turned any way and on any slope", () => {
        /** Whether two squares of these half widths, turned, share a point. */
        const meet = (a: Copy, b: Copy, half: number) => {
            const way = (c: Copy): [number, number] => { const [x, y, z, w] = c.q, l = Math.hypot(1 - 2 * (y * y + z * z), 2 * (x * z - w * y)); return [(1 - 2 * (y * y + z * z)) / l, 2 * (x * z - w * y) / l]; };
            const [ax, az] = way(a), [bx, bz] = way(b), dx = b.x - a.x, dz = b.z - a.z;
            return [[ax, az], [-az, ax], [bx, bz], [-bz, bx]].every(([x, z]) => Math.abs(dx * x + dz * z) < half * a.size * (Math.abs(ax * x + az * z) + Math.abs(-az * x + ax * z)) + half * b.size * (Math.abs(bx * x + bz * z) + Math.abs(-bz * x + bx * z)) - 1e-6);
        };
        const cubes = copies(scatter(on(floor(3)), { count: 600, spacing: 0, size: [0.7, 1.3] }));
        expect(cubes.length).toBeGreaterThan(80);
        for (let i = 0; i < cubes.length; i++) for (let j = 0; j < i; j++) expect(meet(cubes[i], cubes[j], 0.1)).toBe(false);
        for (const slope of [0, 30, 60]) {
            const hill = on(floor(12), transformMatrix4({ rotation: [slope, 0, 0] }, null));
            for (const [upright, high] of [[1, 9], [0, 1.4]]) {
                const cones = copies(scatter(hill, { count: 400, spacing: 0, upright }, [{}], [{ min: [-0.5, 0, -0.5], max: [0.5, high, 0.5], wide: 0.5 }]));
                expect(cones.length).toBeGreaterThan(30);
                // Upright ones from above, those that stand on the slope along it.
                for (let i = 0; i < cones.length; i++) for (let j = 0; j < i; j++) expect(upright ? Math.hypot(cones[i].x - cones[j].x, cones[i].z - cones[j].z) : apart(cones[i], cones[j])).toBeGreaterThan(1 - 1e-6);
            }
        }
    });

    it("keeps away from edges that are eased, and sees none on what is round", () => {
        /** A slab whose top goes over into its sides by an arc of `r` in `n` steps. */
        const slab = (r: number, n: number): BufferGeometry3D => {
            const rings: number[][][] = [];
            for (let i = 0; i <= n; i++) {
                const a = i / n * Math.PI / 2, out = r * (1 - Math.sin(a)), down = r * (1 - Math.cos(a));
                rings.push([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => [x * (1 - out), -down, z * (0.6 - out)]));
            }
            rings.push(rings[n].map(([x, , z]) => [x, -0.1, z]));
            const position: number[] = [], quad = (a: number[], b: number[], c: number[], d: number[]) => position.push(...a, ...c, ...b, ...a, ...d, ...c);
            quad(rings[0][0], rings[0][1], rings[0][2], rings[0][3]);
            for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < 4; k++) quad(rings[i][k], rings[i + 1][k], rings[i + 1][(k + 1) % 4], rings[i][(k + 1) % 4]);
            return { type: "buffer", position, computeNormals: true };
        };
        for (const [r, n] of [[0, 1], [0.02, 1], [0.02, 6], [0.005, 3]]) for (const slope of [5, undefined]) {
            const tops = copies(scatter(on(slab(r, n)), { count: 400, slope, edge: 0.15, height: [-1e-4, 1] }));
            expect(tops.length).toBe(400);
            expect(Math.min(...tops.map((c) => Math.min(1 - Math.abs(c.x), 0.6 - Math.abs(c.z)))), `${r} in ${n}`).toBeGreaterThanOrEqual(0.15 - r - 1e-6);
        }
        for (const [n, edge] of [[48, 0.5], [24, 1.5], [10, 0.4], [10, 3]]) {
            const ball = on(sphere(1, n)), options = { density: 60 };
            expect(scatter(ball, { ...options, edge }).count, `${n} ${edge}`).toBe(scatter(ball, options).count);
        }
        // The border of what a slope leaves is one, on whatever.
        for (const c of copies(scatter(on(sphere(2, 96)), { density: 40, slope: 40, edge: 0.3 }))) expect(Math.acos(c.y / 2) * 180 / Math.PI).toBeLessThan(40 - 0.3 / 2 * 180 / Math.PI + 1.5);
    });

    it("puts the same copies into a small patch of any ground, in no time", () => {
        const grounds = [20, 100, 1000].map((w) => {
            const surface = on(floor(w));
            return quickest(400, () => scatter(surface, { density: 200, mask: { circle: [0, 0], radius: 5 } }));
        });
        const first = names(grounds[0].made);
        for (const { made: s, took } of grounds) {
            expect([s.count, s.over]).toEqual([first.size, undefined]);
            expect(took).toBeLessThan(400);
        }
        for (const options of [{ circle: [3, 1], radius: 1 }, { box: [3, 1], size: 2, soft: 0.5 }, { sphere: [3, 0, 1], radius: 1 }, { path: [[0, 0], [4, 1]], width: 0.4 }, { picture: ["9"], size: 2, center: [3, 1] }, { any: [{ circle: [3, 1], radius: 1 }, { circle: [-300, 1], radius: 1 }] }] as ScatterMask3D[]) {
            expect(scatter(on(floor(2000)), { count: 50, mask: options }).count, JSON.stringify(options)).toBe(50);
        }
        // What would stand there if there were no most, not on all of the ground.
        const over = scatter(on(floor(400)), { density: 20_000, mask: { circle: [0, 0], radius: 5 } }).over!;
        expect(over / (20_000 * Math.PI * 25)).toBeCloseTo(1, 1);
        const cable = on(floor(20, 0.02), transformMatrix4({ rotation: [0, 45, 0] }, null));
        const { made, took } = quickest(600, () => scatter(cable, { count: 5000 }));
        expect(made.count).toBe(5000);
        expect(took).toBeLessThan(600);
    });

    it("carries copies along with a surface that moves and turns", () => {
        const ball = sphere(1), at = (t: Transform3D) => { const { frame, meshes } = framed([{ mesh: ball, at: transformMatrix4(t, null) }]); return surfaceOf(meshes, "", frame); };
        const options: ScatterOptions3D = { density: 60, tilt: 10, clumps: 0.5, mask: { noise: 0.5 }, size: [0.5, 1] };
        const one = scatter(at({ scale: [1, 2, 1] }), options), two = scatter(at({ scale: [1, 2, 1], rotation: [10, 40, 0], position: [1, 2, 3] }), options);
        expect(names(two)).toEqual(names(one));
        // Slopes, heights and masks are around it, and up is up.
        const turned = at({ rotation: [0, 0, 180], position: [0, 5, 0] });
        for (const c of copies(scatter(turned, { density: 60, slope: 30, height: [5.5, 7], upright: 1 }))) { expect(c.y).toBeLessThan(-0.8); expect(up(c)[1]).toBeLessThan(-0.999); }
        for (const c of copies(scatter(turned, { density: 60, mask: { box: [2, 0], size: [4, 4] } }))) expect(c.x).toBeLessThan(1e-9);
    });

    it("knows the box around them as they stand", () => {
        const s = scatter(on(floor(4)), { count: 30, edge: 0.5 }, [{}], [{ min: [-0.1, -0.5, -0.1], max: [0.1, 1, 0.1] }]).sets[0];
        expect([s.min[1], s.max[1]]).toEqual([0, 1.5]);
        expect(s.max[0]).toBeLessThan(1.65);
        const under = scatter(on(floor(4), transformMatrix4({ rotation: [180, 0, 0] }, null)), { count: 30 }).sets[0];
        expect([under.min[1], under.max[1]].map((v) => +v.toFixed(4) + 0)).toEqual([-0.2, 0]);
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
        const hill = floor(4, 4, 60, (x, z) => Math.sin(x * 3) * Math.cos(z * 2)), find = nearestOn(on(hill)), corners = hill.position;
        for (let i = 0; i < 40; i++) {
            const p = [i * 0.17 % 5 - 2.5, i * 0.31 % 3 - 1, i * 0.23 % 5 - 2.5] as const, found = find(...p)!.at;
            let least = Infinity;
            for (let c = 0; c < corners.length; c += 3) least = Math.min(least, Math.hypot(corners[c] - p[0], corners[c + 1] - p[1], corners[c + 2] - p[2]));
            const d = Math.hypot(found[0] - p[0], found[1] - p[1], found[2] - p[2]);
            expect(d).toBeLessThanOrEqual(least + 1e-9);
            expect(d).toBeGreaterThan(least - 0.12);
        }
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

    it("places twenty thousand in no time", () => {
        const surface = on(floor(20, 20, 60, (x, z) => 0.1 * Math.sin(x) * Math.cos(z)));
        const { made, took } = quickest(250, () => scatter(surface, { density: 50, size: [0.7, 1.3], tilt: 10, clumps: 0.5 }));
        expect(made.count).toBeGreaterThan(9000);
        expect(took).toBeLessThan(250);
    });
});
