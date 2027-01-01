import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Geo, Gpu, Graphics3D, Mat, Scene3D, Solid, subframeSamples, type LightData3D, type Material3D, type Subframe } from "@motionscript/core";
import { adapter, boards, lab, linear, most, sunAt } from "./lab.js";

/** What casts a shadow and what doesn't, and the light around it where the maps end. */

const N = 240;
type V3 = [number, number, number];
type Quality = "low" | "medium" | "high";
const QUALITIES: Quality[] = ["low", "medium", "high"];
const white = Mat.lit({ fill: "#ffffff", roughness: 1 });
const flat: V3 = [-90, 0, 0];
const sun = { type: "sun", intensity: 0.64, size: 2, shadow: true } as LightData3D;
const lamp = { type: "lamp", intensity: 0.3, size: 0.1, shadow: true } as LightData3D;
const spot = { type: "spot", intensity: 0.3, size: 0.1, angle: 55, shadow: true } as LightData3D;
/** `light` at `at`, as strong at `target` as its intensity says, which a lamp's tells for a metre away. */
const put = (light: LightData3D, at: V3, target: V3 = [0, 0, 0]) => (light.type === "sun" ? { ...light, ...sunAt(at) } : light.type === "spot" ? { ...light, position: at, target }
    : { ...light, position: at, intensity: (light.intensity ?? 1) * at.reduce((sum, v, i) => sum + (v - target[i]!) ** 2, 0) }) as LightData3D;
const off = (l: LightData3D) => ({ ...l, shadow: false }) as LightData3D;

describe.skipIf(!adapter)("what casts a shadow", { timeout: 180_000 }, () => {
    let one: ReturnType<typeof lab>;
    beforeAll(() => { one = lab(N); });
    afterAll(() => one.free());

    const from = (position: V3, target: V3 = [0, 0, 0], fov = 45) => new Scene3D().perspective({ position, target, fov, near: 0.05, far: 20_000 }).tone({ mapping: null });
    const above = (height: number, width: number) => new Scene3D().orthographic({ position: [0, height, 0], target: [0, 0, 0], up: [0, 0, -1], frustumHeight: width, near: 0.01, far: 50 } as never).tone({ mapping: null });
    const stage = () => new Graphics3D().plane({ width: 20, height: 20, rotation: flat, material: white }).box({ width: 0.6, height: 1, depth: 0.6, position: [0, 0.5, 0], material: white });
    const messages = () => one.issues().map((i) => i.message);
    /** Pixels that are at least 40 darker in `a` than in `b`. */
    const darker = (a: Uint8Array, b: Uint8Array) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (b[i]! - a[i]! > 40) n++; return n; };
    const maps = () => one.passes().filter((p) => p === "r3d-shadow").length;

    it("blocks a lamp and a spot the same in one piece and in many", async () => {
        const thin = Mat.lit({ fill: "#ffffff", roughness: 1, faces: "both" });
        const wall = (light: LightData3D, segments: number) => above(20, 16).shadows().light(put(light, [0, 2, 0], [2, 0, 0]))
            .draw(new Graphics3D().plane({ width: 20, height: 20, rotation: flat, material: white }).plane({ width: 16, height: 3, segments, position: [2, 1.5, 0], rotation: [0, 90, 0], material: thin }));
        const plate = (light: LightData3D, segments: number) => above(1.5, 24).shadows().light(put(light, [0, 3, 0], [3, 0, 0]))
            .draw(new Graphics3D().plane({ width: 60, height: 60, rotation: flat, material: white }).plane({ width: 6, height: 6, segments, rotation: flat, position: [0, 2, 0], material: thin }));
        for (const light of [lamp, spot]) for (const scene of [wall, plate]) {
            const whole = Uint8Array.from(await one.draw(scene(light, 1)));
            const pieces = await one.draw(scene(light, 40));
            expect(darker(whole, pieces) + darker(pieces, whole), `${light.type} ${scene.name}`).toBe(0);
            // Behind the wall, and under the plate, there is nothing to see.
            const at = scene === wall ? 0.8 : 0.6;
            expect(whole[(N / 2 * N + Math.round(N * at)) * 4], `${light.type} ${scene.name}`).toBeLessThan(5);
        }
    });

    const SHADE = "fn shade(in: SurfaceIn) -> vec4f { return vec4f(0.3, 0.5, 0.9, 1.0); }";

    it("lets a lamp out of a bulb that glows or is glass, but not out of one that is lit", async () => {
        const scene = (material: Material3D | null, light = lamp, shadow?: boolean) => {
            const g = stage();
            if (material) g.sphere({ radius: 0.2, position: [1, 2, 0.5], material, ...(shadow !== undefined && { shadow }) });
            return from([0, 4, 6]).shadows().light(put(light, [1, 2, 0.5], [0, 0, 0])).draw(g);
        };
        // Below the bulb in the picture.
        const ground = (px: Uint8Array) => px.subarray(N * Math.round(N * 0.6) * 4);
        for (const light of [lamp, spot]) {
            const bare = Uint8Array.from(ground(await one.draw(scene(null, light))));
            for (const [name, bulb] of Object.entries({ unlit: Mat.lit({ fill: "#fff6d0", lighting: { type: "unlit" } }), emissive: Mat.lit({ fill: "#ffffff", emission: "#ffd890" }), glass: Mat.lit({ fill: "#ffffff", glass: { amount: 1 } }), shade: Mat.shader(SHADE) })) {
                expect(darker(ground(await one.draw(scene(bulb, light))), bare), `${light.type} in ${name}`).toBeLessThan(30);
                expect(messages(), name).toEqual([]);
                expect(ground(await one.draw(scene(bulb, light, true))).reduce((m, v, i) => (i % 4 === 0 ? Math.max(m, v) : m), 0), `${light.type} in ${name} that casts`).toBeLessThan(5);
            }
            expect(ground(await one.draw(scene(white, light))).reduce((m, v, i) => (i % 4 === 0 ? Math.max(m, v) : m), 0)).toBeLessThan(5);
            expect(messages().join()).toMatch(/inside a closed mesh/);
        }
        // The bulb of one lamp still blocks another, and one copy of it only its own.
        const bulb = Mat.lit({ fill: "#fff6d0", lighting: { type: "unlit" } });
        const pair = (both: boolean, shadow?: boolean) => from([0, 6, 7]).shadows().light(put(lamp, [-1.5, 1, 0])).draw(
            new Graphics3D().plane({ width: 20, height: 20, rotation: flat, material: white })
                .instances(Solid.sphere({ radius: 0.3 }), { instances: [{ position: [-1.5, 1, 0] }, ...(both ? [{ position: [0, 0.6, 0] as V3 }] : [])], material: bulb, shadow }));
        const alone = Uint8Array.from(await one.draw(pair(false)));
        const two = Uint8Array.from(await one.draw(pair(true)));
        expect(darker(two, alone)).toBeGreaterThan(200);
        expect(alone.reduce((sum, v) => sum + v, 0)).toBeGreaterThan(two.reduce((sum, v) => sum + v, 0));
        expect(darker(alone, Uint8Array.from(await one.draw(pair(false, false))))).toBeLessThan(5);
    });

    it("lets the sun through a dome of sky, and not through a room", async () => {
        const scene = (more?: (g: Graphics3D) => void) => { const g = stage(); more?.(g); return from([0, 3, 7]).shadows().light(put(sun, [3, 5, 2])).draw(g); };
        const bare = Uint8Array.from(await one.draw(scene()));
        const ground = bare[(Math.round(N * 0.75) * N + 20) * 4]!;
        const domes: Record<string, Material3D> = {
            "unlit from inside": Mat.lit({ fill: "#88aaff", lighting: { type: "unlit" }, faces: "back" }),
            "unlit from both sides": Mat.lit({ fill: "#88aaff", lighting: { type: "unlit" }, faces: "both" }),
            emissive: Mat.lit({ fill: "#000000", emission: "#88aaff", faces: "back" }),
            shade: Mat.shader(SHADE, { faces: "back" }),
        };
        for (const [name, material] of Object.entries(domes)) {
            const px = await one.draw(scene((g) => g.sphere({ radius: 100, material })));
            const lower = (a: Uint8Array) => a.subarray(N * Math.round(N * 0.6) * 4);
            expect(most(Uint8Array.from(lower(px)), lower(bare)), name).toBeLessThan(12);
            const asked = await one.draw(scene((g) => g.sphere({ radius: 100, material, shadow: true })));
            expect(asked[(Math.round(N * 0.75) * N + 20) * 4], `${name}, told to cast`).toBeLessThan(5);
        }
        // Lit walls all around keep the sun out, seen from inside or from both sides.
        for (const faces of ["back", "both"] as const) {
            const walls = Mat.lit({ fill: "#ffffff", roughness: 1, faces });
            const px = await one.draw(from([0, 1.5, 4.5], [0, 1, 0]).shadows().light(put(sun, [3, 1.2, 0])).draw(new Graphics3D()
                .plane({ width: 10, height: 10, rotation: flat, material: white })
                .box({ width: 10, height: 6, depth: 10, position: [0, 2.99, 0], material: walls })));
            expect(px[(Math.round(N * 0.85) * N + N / 2) * 4], `a closed room, ${faces}`).toBeLessThan(5);
        }
        expect(ground).toBeGreaterThan(100);
    });

    it("leaves light where a mesh is drawn outside the box it is known by", async () => {
        // A program's ground, a morphed one and one a vertex shader moves, each 2 behind where it is said to be.
        const quad = Gpu.program({
            types: "struct Vtx { position: vec3f, normal: vec3f, uv: vec2f }",
            buffers: { verts: Gpu.buffer({ type: "Vtx", count: 6 }) },
            passes: [Gpu.kernel(`@compute @workgroup_size(6) fn mesh(@builtin(global_invocation_id) id: vec3u) {
                let c = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0))[id.x];
                verts[id.x] = Vtx(vec3f(c, -2.0), vec3f(0.0, 0.0, 1.0), c * 0.5 + 0.5);
            }`, { over: "verts" })],
        });
        const moved = "fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.z -= 2.0; return v; }\nfn surface(in: SurfaceIn) -> Surface { return new_surface(in); }";
        const model = await boards({ name: "board", morph: -2 });
        const grounds: Record<string, (g: Graphics3D) => void> = {
            "a program's": (g) => g.mesh(Geo.gpu({ vertices: quad.buffers.verts }), { material: white }),
            "a program's, in its box": (g) => g.mesh(Geo.gpu({ vertices: quad.buffers.verts, bounds: { min: { x: -1, y: -1, z: -2 }, max: { x: 1, y: 1, z: -2 } } }), { material: white }),
            morphed: (g) => g.model({ src: "board.glb", parts: { board: white } }),
            moved: (g) => g.plane({ width: 2, height: 2, material: Mat.shader(moved) }),
            "moved, with `reach`": (g) => g.plane({ width: 2, height: 2, material: Mat.shader(moved, { reach: 2 }) }),
        };
        const whole = new Set(["a program's, in its box", "morphed", "moved, with `reach`"]);
        const scene = (quality: Quality, ground: (g: Graphics3D) => void, light = sun) => {
            const g = new Graphics3D().box({ width: 0.4, height: 0.4, depth: 0.4, position: [0.4, 0.4, 0], material: white });
            ground(g);
            return from([0, 0, 4], [0, 0, -1], 40).shadows({ quality }).light(put(light, [1, 1, 4])).draw(g);
        };
        const plain = (g: Graphics3D) => { g.plane({ width: 2, height: 2, position: [0, 0, -2], material: white }); };
        for (const quality of QUALITIES) {
            const right = Uint8Array.from(await one.draw(scene(quality, plain))), lit = Uint8Array.from(await one.draw(scene(quality, plain, off(sun))));
            expect(darker(right, lit), quality).toBeGreaterThan(100);
            for (const [name, ground] of Object.entries(grounds)) {
                const px = await one.draw(scene(quality, ground), {}, model);
                // Outside its box a shadow has a sharper edge: nothing said it falls that far.
                expect(darker(px, right), `${name}, ${quality}`).toBeLessThan(whole.has(name) && quality !== "low" ? 10 : 100);
                if (whole.has(name)) expect(darker(right, px), `${name}, ${quality}: its shadow`).toBeLessThan(quality === "low" ? 40 : 10);
            }
        }
    });

    const thing = () => new Graphics3D().plane({ width: 8, height: 8, rotation: flat, material: white }).box({ width: 0.3, height: 0.3, depth: 0.3, position: [0, 0.15, 0], material: white });
    const LIT: [string, LightData3D, V3][] = [["lamp", lamp, [0.4, 0.9, 0.3]], ["sun", sun, [4, 5, 2]]];

    it("keeps a lamp's near shadows while something is parked far away", async () => {
        for (const [name, light, at] of LIT) {
            const shadowed = async (parked: number) => {
                const scene = (l: LightData3D) => { const g = thing(); if (parked) g.box({ position: [0, -parked, 0], material: white }); return from([0, 1.6, 2.6], [0, 0.2, 0], 40).shadows().light(put(l, at)).draw(g); };
                return darker(Uint8Array.from(await one.draw(scene(light))), await one.draw(scene(off(light))));
            };
            const alone = await shadowed(0);
            expect(alone, name).toBeGreaterThan(300);
            for (const parked of [200, 1000, 5000]) expect(Math.abs(await shadowed(parked) - alone), `${name}, ${parked}`).toBeLessThan(0.05 * alone);
        }
    });

    it("leaves out a mesh that is nowhere, and says so", async () => {
        const scene = (x: number | null, light = sun) => { const g = thing(); if (x !== null) g.sphere({ radius: 0.1, position: [x, 0.1, 0], material: white }); return from([0, 1.6, 2.6], [0, 0.2, 0], 40).shadows().light(put(light, [4, 5, 2])).draw(g); };
        const right = Uint8Array.from(await one.draw(scene(null)));
        for (const x of [NaN, Infinity]) {
            expect(most(right, await one.draw(scene(x))), `${x}`).toBe(0);
            expect(messages().join()).toMatch(/aren't finite numbers/);
        }
    });

    it("takes a `shadow` it doesn't know as none said, and says so", async () => {
        const scene = (mesh: unknown, light: unknown) => from([0, 1.6, 2.6], [0, 0.2, 0], 40).shadows().light(put({ ...sun, shadow: light } as LightData3D, [4, 5, 2]))
            .draw(new Graphics3D().plane({ width: 8, height: 8, rotation: flat, material: white }).box({ width: 0.3, height: 0.3, depth: 0.3, position: [0, 0.15, 0], material: white, ...(mesh !== undefined && { shadow: mesh as boolean }) }));
        const casts = Uint8Array.from(await one.draw(scene(undefined, true))), none = Uint8Array.from(await one.draw(scene(undefined, false)));
        expect(messages()).toEqual([]);
        expect(darker(casts, none)).toBeGreaterThan(200);
        for (const wrong of [{ softness: 0.5 }, "yes", 1]) {
            expect(most(casts, await one.draw(scene(wrong, true)))).toBe(0);
            expect(messages().join()).toMatch(/A mesh's `shadow`: it is true, false or `\{ cast, receive \}`/);
        }
        for (const wrong of ["receive", "false", 1]) {
            expect(most(casts, await one.draw(scene(undefined, wrong)))).toBe(0);
            expect(messages().join()).toMatch(/A `sun` light's `shadow` is true or false/);
        }
        expect(most(casts, await one.draw(scene(undefined, { softness: 0.5 })))).toBeLessThan(255);
        expect(messages().join()).toMatch(/not options/);
        expect(maps()).toBeGreaterThan(0);
    });

    it("gives no place to a light with nothing to show", async () => {
        const scene = (useless: boolean) => {
            // Looks away from all that can be in a sun's shadow.
            const s = from([0, 1.6, 2.6], [0, 3, 6], 40).shadows();
            if (useless) s.light(put({ ...sun, intensity: 9 } as LightData3D, [4, 5, 2]));
            for (let i = 0; i < 4; i++) s.light({ type: "spot", intensity: 0.1 + i * 0.02, angle: 40, size: 0.05, shadow: true, target: [0, 0, 0], position: [Math.cos(i) * 2, 2, Math.sin(i) * 2] });
            return s.draw(thing());
        };
        for (const useless of [false, true]) {
            await one.draw(scene(useless));
            expect(maps(), `${useless}`).toBe(4);
            expect(messages(), `${useless}`).toEqual([]);
        }
    });

    it("isn't lifted everywhere for one coarse round part, and is the same in a scene that had no shadows before", async () => {
        const slab = (R: number, rows: number) => {
            const position = [-7, 0, -5, 7, 0, -5, 7, 0, 5, -7, 0, 5], normal = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], index = [0, 2, 1, 0, 3, 2];
            if (R) for (let j = 0; j <= rows / 2; j++) for (let i = 0; i <= rows; i++) {
                const a = (j / rows) * 2 * Math.PI, t = (i / rows) * 2 * Math.PI, n = [Math.sin(a) * Math.cos(t), Math.cos(a), Math.sin(a) * Math.sin(t)] as const;
                normal.push(...n);
                position.push(-5 + R * n[0], R * n[1], -3 + R * n[2]);
                const p = 4 + j * (rows + 1) + i, q = p + rows + 1;
                if (j < rows / 2 && i < rows) index.push(p, p + 1, q, p + 1, q + 1, q);
            }
            return { type: "buffer" as const, position: Float32Array.from(position), normal: Float32Array.from(normal), index: Uint32Array.from(index) };
        };
        const low = { width: 0.5, height: 0.08, depth: 0.5, position: [1, 0.04, 0.6] as V3, material: white };
        const scene = (mesh: ReturnType<typeof slab>, light = sun) => { const s = from([0.4, 2.2, 3.6], [0.7, 0.1, 0.4], 25); return (light === sun ? s.shadows() : s).light(put(light, [3, 3, 1])).draw(new Graphics3D().mesh(mesh, { material: white }).box(low)); };
        const fine = Uint8Array.from(await one.draw(scene(slab(2, 64))));
        expect(darker(fine, await one.draw(scene(slab(2, 64), off(sun))))).toBeGreaterThan(50);
        for (const rows of [16, 12]) {
            const mesh = slab(2, rows);
            const first = Uint8Array.from(await one.draw(scene(mesh)));
            expect(darker(first, fine) + darker(fine, first), `${rows}`).toBeLessThan(10);
            const later = slab(2, rows);
            await one.draw(scene(later, off(sun)));
            expect(most(first, await one.draw(scene(later))), `${rows}, drawn without first`).toBe(0);
        }
    });

    it("doesn't shift others' shadows as something small comes by the camera", async () => {
        const scene = (x: number) => {
            const g = new Graphics3D().plane({ width: 60, height: 60, rotation: flat, material: white }).box({ width: 0.02, height: 0.02, depth: 0.02, position: [x, 2.9, 6.3], material: white });
            for (let i = -3; i <= 3; i++) g.box({ width: 0.12, height: 1 + 0.1 * i, depth: 0.12, position: [i * 0.8, 0.5, -(i % 3) * 0.7], rotation: [0, i * 17, 0], material: white });
            return from([0, 3, 7], [0, 0.3, 0], 40).shadows().light(put(sun, [3, 5, 2])).draw(g);
        };
        const below = (a: Uint8Array) => Uint8Array.from(a.subarray(N * Math.round(N * 0.35) * 4));
        const without = below(await one.draw(scene(-5)));
        for (const x of [-0.4, -0.1, 0, 0.3]) expect(darker(below(await one.draw(scene(x))), without), `${x}`).toBeLessThan(5);
    });
});

/** `count` samples of an export of `scene`, in linear light. */
async function exported(one: ReturnType<typeof lab>, size: number, scene: () => Scene3D, count: number): Promise<Float32Array> {
    const sum = new Float32Array(size * size);
    for (const s of subframeSamples(count) as Subframe[]) {
        const px = await one.draw(scene(), {}, undefined, s, count);
        for (let i = 0; i < sum.length; i++) sum[i] += linear(px[i * 4]!) / count;
    }
    return sum;
}

describe.skipIf(!adapter)("a wide light's shadow", { timeout: 180_000 }, () => {
    it("is dark in full shadow, as an export has it", async () => {
        const size = 640, one = lab(size);
        const g = new Graphics3D().plane({ width: 14, height: 14, segments: 40, rotation: flat, material: white })
            .box({ width: 2.4, height: 0.08, depth: 1.4, position: [0, 1.04, 0], material: white }).sphere({ radius: 0.3, position: [0, 1.38, 0], material: white });
        for (const x of [-1.1, 1.1]) for (const z of [-0.6, 0.6]) g.box({ width: 0.06, height: 1, depth: 0.06, position: [x, 0.5, z], material: white });
        for (const quality of ["medium", "high"] as const) {
            const scene = () => new Scene3D().perspective({ position: [0, 3, 6.5], target: [0, 0.4, 0], fov: 42 }).tone({ mapping: null }).shadows({ quality })
                .light({ type: "spot", intensity: 0.136, angle: 55, size: 0.5, penumbra: 0.2, shadow: true, target: [0, 0, 0], position: [2, 3, 1] }).draw(g);
            const right = await exported(one, size, scene, 64), drawn = await one.draw(scene());
            // Lit where nothing of the light is seen from: right along the edges one pixel is, and next to none two pixels in.
            let edge = 0, inside = 0;
            for (let y = 2; y < size - 2; y++) for (let x = 2; x < size - 2; x++) {
                const i = y * size + x;
                if (right[i] !== 0 || drawn[i * 4]! <= 40) continue;
                edge++;
                if ([-2, 2, -2 * size, 2 * size].every((d) => right[i + d] === 0)) inside++;
            }
            expect(edge, `${quality}, of 869 and 1230 before`).toBeLessThan(550);
            expect(inside, quality).toBeLessThan(150);
        }
        one.free();
    });

    it("does not tear where a near shadow meets a far one", async () => {
        const size = 480, one = lab(size);
        for (const light of [{ ...sun, size: 9 }, { ...sun, size: 16 }, { ...spot, size: 1.6 }] as LightData3D[]) {
            const scene = () => new Scene3D().orthographic({ position: [0, 5, 0], target: [0, 0, 0], up: [0, 0, -1], frustumHeight: 4, near: 0.01, far: 10 } as never).tone({ mapping: null }).shadows({ quality: "high" })
                .light(put(light, [-4, 5, 1]))
                .draw(new Graphics3D().plane({ width: 30, height: 30, rotation: flat, material: white }).box({ width: 3, height: 0.02, depth: 8, position: [-1.5, 0.14, 0], material: white }).sphere({ radius: 0.7, position: [-1.1, 1.5, 0], material: white }));
            const right = await exported(one, size, scene, 64), drawn = Float32Array.from(await one.draw(scene())).filter((_, i) => i % 4 === 0).map(linear);
            // Pixels unlike the eight around them, where the export has no edge.
            let torn = 0;
            for (let y = 2; y < size - 2; y++) for (let x = 2; x < size - 2; x++) {
                let sum = 0, low = 1, high = 0;
                for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
                    const at = (y + j) * size + x + i;
                    sum += drawn[at]!;
                    low = Math.min(low, right[at]!);
                    high = Math.max(high, right[at]!);
                }
                if (high - low < 0.08 && Math.abs(drawn[y * size + x]! - sum / 9) > 0.05) torn++;
            }
            expect(torn, `${light.type} ${light.size}, of 12, 59 and 1 before`).toBeLessThan(10);
        }
        one.free();
    });

    it("is as wide on both sides of where two faces of a lamp's maps meet, and as an export has it", async () => {
        const size = 480, one = lab(size);
        for (const width of [0.5, 1, 1.5]) {
            // Dim enough that no white is cut off.
            const scene = (shadow: boolean) => new Scene3D().orthographic({ position: [-1, 1, 0], target: [-1, 0, 0], up: [0, 0, -1], frustumHeight: 6, near: 0.01, far: 5 } as never).tone({ mapping: null }).shadows()
                .light(put({ ...lamp, size: width, shadow } as LightData3D, [2, 3, 1]))
                .draw(new Graphics3D().plane({ width: 30, height: 30, rotation: flat, material: white }).box({ width: 2.4, height: 0.02, depth: 1.4, position: [0, 1.04, 0], material: white }));
            const lit = Float32Array.from(await one.draw(scene(false))).filter((_, i) => i % 4 === 0).map(linear);
            const preview = Float32Array.from(await one.draw(scene(true))).filter((_, i) => i % 4 === 0).map(linear), right = await exported(one, size, () => scene(true), 64);
            /** Of the penumbra across, from a tenth of the light to nine, on average over columns around `x`. */
            const across = (px: Float32Array, x: number) => {
                let rows = 0;
                const middle = Math.round(((x + 1) / 6 + 0.5) * size);
                for (let c = middle - 4; c <= middle + 4; c++) for (let y = size / 2; y < size; y++) { const s = px[y * size + c]! / lit[y * size + c]!; if (s > 0.1 && s < 0.9) rows++; }
                return (rows / 9 / size) * 6;
            };
            for (const x of [-1.4, -1.1, -0.9, -0.6]) expect(Math.abs(across(preview, x) / across(right, x) - 1), `${width} at ${x}: ${across(preview, x)} for ${across(right, x)}`).toBeLessThan(0.15);
        }
        one.free();
    });
});
