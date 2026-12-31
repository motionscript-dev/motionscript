import { Env, Geo, Gpu, Graphics3D, Mask, Mat, Post, Scene3D, Solid, type LightData3D, type Material3D } from "@motionscript/core";
import { NativeRenderer } from "../index.js";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { adapter, boards, grey, lab, linear, model, most, picture, SIZE, type Rgb } from "./lab.js";

/** Rays beside what else decides how a thing is drawn, moved or lit. */

const at = (px: Uint8Array, u: number, v: number): Rgb => {
    const size = Math.sqrt(px.length / 4), i = (Math.floor(v * size) * size + Math.floor(u * size)) * 4;
    return [linear(px[i]!), linear(px[i + 1]!), linear(px[i + 2]!)];
};
const matt = (fill: string, more: object = {}) => Mat.lit({ fill, roughness: 1, ior: 1, ...more } as never);
const glow = (color: string) => matt("#000000", { emission: color });
const MIRROR = Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 });

afterAll(() => NativeRenderer.releaseDevice());

/** A model file of a ball in so many triangles, at each of `places`. */
function balls(places: readonly Rgb[], around = 160, down = 80): Promise<unknown> {
    const normals = Float32Array.from(Array.from({ length: (down + 1) * (around + 1) }, (_, i): Rgb => {
        const [a, b] = [((i % (around + 1)) / around) * Math.PI * 2, (Math.floor(i / (around + 1)) / down) * Math.PI];
        return [Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)];
    }).flat());
    const indices = Uint32Array.from(Array.from({ length: down * around }, (_, i) => {
        const v = i + Math.floor(i / around), below = v + around + 1;
        return [v, v + 1, below, v + 1, below + 1, below];
    }).flat());
    const lists = [normals.map((v) => v * 0.3), normals, indices, Float32Array.from(places.flat())];
    let end = 0;
    const bufferViews = lists.map((l) => ({ buffer: 0, byteOffset: (end += l.byteLength) - l.byteLength, byteLength: l.byteLength }));
    return model({
        asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], materials: [{ name: "ball" }], extensionsUsed: ["EXT_mesh_gpu_instancing"],
        nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 3 } } } }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }], bufferViews,
        accessors: lists.map((l, i) => ({ bufferView: i, componentType: i === 2 ? 5125 : 5126, count: i === 2 ? l.length : l.length / 3, type: i === 2 ? "SCALAR" : "VEC3" })),
        buffers: [{ byteLength: end, uri: `data:application/octet-stream;base64,${Buffer.concat(lists.map((l) => Buffer.from(l.buffer))).toString("base64")}` }],
    });
}

const CROWD = Array.from({ length: 90 }, (_, i): Rgb => [(i % 10) * 0.7 - 3.15, 0.3 + Math.floor(i / 30) * 0.7, (Math.floor(i / 10) % 3) * -0.8]);
/** What `draw` puts in a room with a mirror for a wall and a pane of glass before half of it. */
const room = (draw: (g: Graphics3D) => Graphics3D, x = 0) => new Scene3D().perspective({ position: [0.6 + x, 1.5, 5], target: [0, 0.9, -1], fov: 55 }).environment(Env.studio({})).indirect({ rays: true }).post([Post.ssr({ rays: true })])
    .light({ type: "sun", orbit: 40, elevation: 50, shadow: true }).shadows().draw(draw(new Graphics3D()
        .box({ width: 9, height: 0.2, depth: 7, position: [0, -0.1, 0], material: Mat.lit({ fill: "#c8b8a0", roughness: 0.8 }) })
        .box({ width: 9, height: 4, depth: 0.2, position: [0, 2, -3], material: MIRROR })
        .box({ width: 2.4, height: 2.6, depth: 0.1, position: [-1.4, 1.3, 1.2], material: Mat.lit({ fill: "#ffffff", roughness: 0, glass: { amount: 1, thickness: 0.1 } }) })));

describe.skipIf(!adapter)("a room with a mirror and glass", () => {
    const was = process.env.MS_CLUSTERS;
    afterEach(() => { if (was === undefined) delete process.env.MS_CLUSTERS; else process.env.MS_CLUSTERS = was; });

    it("is one picture wherever the camera was before", { timeout: 60_000 }, async () => {
        const one = lab(256), scene = (x: number) => room((g) => g.instances(Solid.sphere({ radius: 0.3 }), { instances: CROWD.slice(0, 40).map((position) => ({ position })), material: matt("#c06030") } as never), x);
        const first = await one.draw(scene(0));
        for (const x of [0.03, 0.4]) await one.draw(scene(x));
        expect(most(first, await one.draw(scene(0)))).toBe(0);
        one.free();
    });

    // The rays meet the whole mesh, the picture draws its clusters: apart from edges nothing may tell.
    it.each([["matt", Mat.lit({ fill: "#c06030", roughness: 0.9 })], ["chrome", Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0.05 })]])("shows a crowd drawn by its clusters as it is whole: %s", { timeout: 120_000 }, async (_, material: Material3D) => {
        const crowd = await balls(CROWD), scene = room((g) => g.model({ src: "balls.glb", parts: { ball: material } } as never));
        const drawn = async (clusters: string) => {
            process.env.MS_CLUSTERS = clusters;
            const one = lab(256), px = await one.draw(scene, {}, crowd), said = { px, clustered: one.stats().clustered3d!, issues: one.issues() };
            one.free();
            return said;
        };
        const [whole, parts] = [await drawn("0"), await drawn("0.25")];
        expect([whole.issues, parts.issues]).toEqual([[], []]);
        expect(whole.clustered).toBe(0);
        expect(parts.clustered).toBeGreaterThan(0);
        const off = parts.px.map((v, i) => Math.abs(v - whole.px[i]!)).sort();
        expect(off[Math.floor(off.length * 0.98)]).toBeLessThan(20);
        expect(Math.abs(parts.px.reduce((sum, v, i) => sum + v - whole.px[i]!, 0) / off.length)).toBeLessThan(0.1);
        // The floor before them and the glass over them, which only light from them changes.
        for (const [u, v] of [[0.2, 0.92], [0.5, 0.95], [0.8, 0.92], [0.1, 0.16], [0.3, 0.2]] as const) expect(most(at(parts.px, u, v) as never, at(whole.px, u, v) as never), `${u}, ${v}`).toBeLessThan(0.01);
    });
});

describe.skipIf(!adapter)("what a mirror shows of", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    /** A mirror seen head on, and what `draw` puts behind the camera. */
    const mirror = (draw: (g: Graphics3D) => Graphics3D, more: (s: Scene3D) => Scene3D = (s) => s) => more(new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(null).post([Post.ssr({ rays: true })]))
        .draw(draw(new Graphics3D().box({ width: 6, height: 6, depth: 0.1, position: [0, 0, -2.05], material: MIRROR })));

    it("copies whose places come as flat arrays: the same as one by one", async () => {
        const card = Solid.box({ width: 1.4, height: 3, depth: 0.1 }), material = glow("#00ff00");
        const [a, b]: [Rgb, Rgb] = [[-1, 0, 1], [1, 0.5, 1]];
        const listed = await one.draw(mirror((g) => g.instances(card, { instances: [{ position: a }, { position: b }], material } as never)));
        const flat = await one.draw(mirror((g) => g.instances(card, { instances: { positions: Float32Array.from([...a, ...b]) }, material } as never)));
        expect(one.issues()).toEqual([]);
        expect(at(flat, 0.35, 0.5)[1]).toBeGreaterThan(0.9);
        expect(most(listed, flat)).toBe(0);
    });

    it("a light for some objects only: it lights those there too, and no other", async () => {
        const boards = (only?: string[]) => mirror((g) => g, (s) => {
            for (const [id, x] of [["left", -1], ["right", 1]] as const) {
                s.begin({ id, name: id, transform: {} });
                s.draw(new Graphics3D().box({ width: 1.6, height: 3, depth: 0.1, position: [x, 0, 1.5], material: matt("#ffffff") }));
                s.end();
            }
            return s.light({ type: "sun", orbit: -90, elevation: 10, only } as LightData3D);
        });
        const [all, some] = [await one.draw(boards()), await one.draw(boards(["right"]))];
        expect(at(all, 0.35, 0.5)[0]).toBeGreaterThan(0.1);
        expect(Math.max(...at(some, 0.35, 0.5))).toBeLessThan(0.005);
        expect(at(some, 0.65, 0.5)).toEqual(at(all, 0.65, 0.5));
    });

    it("relief by pixels: the flat wall it is on, with its colours", async () => {
        const bricks = (relief?: object) => mirror((g) => g.box({ width: 4, height: 4, depth: 0.1, position: [0, 0, 1.5], material: matt("#000000", { emission: "#808080", maps: { height: { noise: "fbm", scale: 2 } }, relief }) }));
        const [sunk, flat] = [await one.draw(bricks({ height: 0.1, by: "pixels" })), await one.draw(bricks({ height: 0 }))];
        expect(one.issues()).toEqual([]);
        expect(at(flat, 0.5, 0.5)[0]).toBeGreaterThan(0.1);
        expect(most(sunk, flat)).toBeLessThanOrEqual(1);
    });

    it("a script that goes by the clock: what it is at that time", async () => {
        const blinks = Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.0); s.emission = vec3f(fract(in.time), 0.0, 1.0); return s; }");
        const scene = (time: number) => mirror((g) => g.box({ width: 3, height: 3, depth: 0.1, position: [0, 0, 1], material: blinks }), (s) => Object.assign(s, { elapsed: time }));
        const [early, late] = [await one.draw(scene(0.25)), await one.draw(scene(1.75))];
        expect(one.issues()).toEqual([]);
        expect(at(early, 0.5, 0.5)[0]).toBeCloseTo(0.25, 1);
        expect(at(late, 0.5, 0.5)[0]).toBeCloseTo(0.75, 1);
    });

    it("a material with sixty-four layers: each of them", { timeout: 60_000 }, async () => {
        const layers = Array.from({ length: 64 }, (_, i) => ({
            mask: Mask.picture(picture(8, (x, y) => (y * 8 + x === i ? [255, 255, 255] : [0, 0, 0])), { scale: 1 }), material: { fill: "#000000", roughness: 1, emission: `rgb(${3 * i + 40}, ${240 - 3 * i}, 90)` },
        }));
        const board = (z: number) => new Graphics3D().box({ width: 4, height: 4, depth: 0.1, position: [0, 0, z], material: matt("#000000", { layers }) });
        const px = await one.draw(mirror((g) => g.box({ width: 4, height: 4, depth: 0.1, position: [0, 0, 1], material: matt("#000000", { layers }) })));
        // As far off as by way of the mirror, and the other way round.
        const seen = await one.draw(new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, 2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(null).draw(board(5)));
        expect(one.issues()).toEqual([]);
        const colors = new Set<number>();
        for (let y = 20; y < 76; y++) for (let x = 20; x < 76; x++) for (let k = 0; k < 3; k++) {
            const here = px[(y * SIZE + x) * 4 + k]!;
            colors.add(here);
            if (Math.abs(here - seen[(y * SIZE + SIZE - 1 - x) * 4 + k]!) > 6) expect.fail(`${x}, ${y}: ${here} for ${seen[(y * SIZE + SIZE - 1 - x) * 4 + k]}`);
        }
        expect(colors.size).toBeGreaterThan(100);
    });

    it("a model that morphs: where the morph has it", async () => {
        const board = (z: number) => mirror((g) => g.model({ src: "board.glb", position: [0.3, 0, z], parts: { board: matt("#000000", { emission: "#00ff00", faces: "both" }) } }));
        const [near, far] = [await one.draw(board(1), {}, await boards({ name: "board" })), await one.draw(board(3), {}, await boards({ name: "board" }))];
        expect(at(far, 0.53, 0.5)[1]).toBeGreaterThan(0.9);
        expect(most(near, far)).toBeGreaterThan(100);
        expect(most(await one.draw(board(1), {}, await boards({ name: "board", morph: 2 })), far)).toBeLessThanOrEqual(1);
        expect(one.issues()).toEqual([]);
    });

    let revision = 0;
    it("a mesh that is filled again each frame: where it is now", async () => {
        const card = (x: number, z = 1) => new Float32Array([-1, -1.5, 0, 1, -1.5, 0, 1, 1.5, 0, -1, 1.5, 0].map((v, i) => v + (i % 3 === 0 ? x : i % 3 === 2 ? z : 0)));
        const scene = (x: number) => mirror((g) => g.mesh(Geo.buffer({ position: card(x), index: new Uint32Array([0, 1, 2, 0, 2, 3]), revision: ++revision }), { material: matt("#000000", { emission: "#00ff00", faces: "both" }) }));
        for (const x of [-1, 0, 1, -1]) {
            const px = await one.draw(scene(x));
            expect(at(px, 0.5 + x * 0.17, 0.5)[1], `${x}`).toBeGreaterThan(0.9);
            expect(at(px, 0.5 - x * 0.17, 0.5)[1] > 0.5, `${x}`).toBe(x === 0);
        }
    });
});

describe.skipIf(!adapter)("what moves", () => {
    const side = 24;
    const index = Uint32Array.from(Array.from({ length: side * side }, (_, i) => { const v = i + Math.floor(i / side), below = v + side + 1; return [v, below, v + 1, v + 1, below, below + 1]; }).flat());
    let revision = 0;
    /** Waves over a sheet that is turned, and stretched more and more. */
    const sheet = (t: number) => Geo.buffer({ index, revision: ++revision, position: Float32Array.from(Array.from({ length: (side + 1) ** 2 }, (_, i): Rgb => {
        const [x, z] = [(i % (side + 1)) / side - 0.5, Math.floor(i / (side + 1)) / side - 0.5];
        return [x * 2 * (1 + t), 0.8 + 0.3 * Math.sin(x * 9 + t * 5) * Math.cos(z * 7), z * 2 - 0.4];
    }).flat()) });
    const swarm = (t: number) => Float32Array.from(Array.from({ length: 300 }, (_, k): Rgb => [Math.cos(k * 2.4 + t * 3) * Math.sqrt(k / 30), 0.2 + Math.abs(Math.sin(k + t * 4)) * 1.6, Math.sin(k * 2.4 + t * 3) * Math.sqrt(k / 60)]).flat());
    const kinds: Record<string, (g: Graphics3D, t: number) => Graphics3D> = {
        "a mesh": (g, t) => g.mesh(sheet(t), { material: Mat.lit({ fill: "#3060c0", roughness: 0.5, faces: "both" }) }),
        "many copies": (g, t) => g.instances(Solid.box({ width: 0.12, height: 0.12, depth: 0.12 }), { instances: { positions: swarm(t) }, material: matt("#c06030") } as never),
        // Two walls in one place, so that a ray meets both as near.
        "things in one place": (g, t) => g.box({ width: 1, height: 1, depth: 1, position: [t, 0.6, 0], material: glow("#ff0000") }).box({ width: 1, height: 1, depth: 1, position: [t, 0.6, 0], material: glow("#0000ff") })
            .instances(Solid.box({ width: 0.12, height: 0.12, depth: 0.12 }), { instances: { positions: swarm(t).slice(0, 60) }, material: matt("#c06030") } as never),
    };
    // Its tree is the one of another frame there, fitted to where it is now.
    it.each(Object.entries(kinds))("is met where it is, whatever was drawn before: %s", { timeout: 60_000 }, async (_, draw) => {
        const scene = (t: number) => room((g) => draw(g, t));
        const played = lab(192);
        for (const t of [0, 0.05, 0.1, 0.9, 0.15]) await played.draw(scene(t));
        for (const t of [0.2, 0.7]) {
            const alone = lab(192);
            expect(most(await played.draw(scene(t)), await alone.draw(scene(t))), `${t}`).toBe(0);
            alone.free();
        }
        expect(played.issues()).toEqual([]);
        played.free();
    });
});

describe.skipIf(!adapter)("a scene drawn aside for a script", () => {
    const TRACES = Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.0); s.emission = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), trace(in.world, vec3f(0.0, 0.0, 1.0)).hit); return s; }");
    it("sends no rays, and leaves those of the picture as they are", { timeout: 60_000 }, async () => {
        const one = lab();
        const scene = (aside: boolean, x = 0) => {
            const s = new Scene3D().perspective({ position: [x, 0, 4], target: [x, 0, 0], fov: 40 }).tone({ mapping: null }).indirect({ rays: true }).environment(grey(0.5));
            s.begin({ id: "card", name: "card", transform: {} });
            s.draw(new Graphics3D().plane({ width: 2, height: 2, material: TRACES }));
            s.end();
            // Behind the camera, so that the card's rays hit it.
            s.draw(new Graphics3D().box({ width: 4, height: 4, depth: 0.1, position: [0, 0, 6], material: matt("#808080") }));
            const program = Gpu.program({ textures: { shapes: Gpu.grid("frame") }, passes: [Gpu.scene({ into: "shapes", only: ["card"], material: TRACES })] });
            return aside ? s.post([Post.shader("fn post(in: PostIn) -> vec4f { return select(in.color, vec4f(sample_shapes(in.uv).rgb, 1.0), in.uv.x > 0.5); }", { textures: { shapes: program.textures.shapes } })]) : s;
        };
        const first = await one.draw(scene(true));
        expect(one.issues()).toEqual([]);
        expect(at(first, 0.4, 0.5)[0]).toBeGreaterThan(0.9);
        expect(at(first, 0.6, 0.5)[0]).toBeLessThan(0.02);
        expect(at(first, 0.6, 0.5)[1]).toBeGreaterThan(0.9);
        const plain = await one.draw(scene(false, 0.2));
        expect(at(plain, 0.6, 0.5)[0]).toBeGreaterThan(0.9);
        expect(most(first, await one.draw(scene(true)))).toBe(0);
        one.free();
    });
});

describe.skipIf(!adapter)("bounced light by rays", () => {
    it("of a light for some objects only comes off those alone", async () => {
        const one = lab();
        const scene = (only: string[]) => {
            const s = new Scene3D().perspective({ position: [0, 1, 3], target: [0, 0.4, 0], fov: 50 }).tone({ mapping: null }).indirect({ rays: true }).environment(grey(0)).light({ type: "sun", orbit: 0, elevation: 30, only } as LightData3D);
            s.begin({ id: "wall", name: "wall", transform: {} });
            s.draw(new Graphics3D().box({ width: 0.2, height: 3, depth: 3, position: [-1, 1.5, 0], material: matt("#ff0000") }));
            s.end();
            return s.draw(new Graphics3D().box({ width: 4, height: 0.2, depth: 4, position: [0, -0.1, 0], material: matt("#ffffff") }));
        };
        expect(at(await one.draw(scene(["wall"])), 0.4, 0.75)[0]).toBeGreaterThan(0.02);
        expect(Math.max(...at(await one.draw(scene(["no one"])), 0.4, 0.75))).toBeLessThan(0.002);
        one.free();
    });

    // The second lies turned, so that its spots do too.
    it.each(["full", "balanced"] as const)("goes on evenly where one box lies flush with the next: %s", { timeout: 60_000 }, async (rays) => {
        const SIZE = 192, one = lab(SIZE);
        one.preview(rays);
        const step = async (laid: (g: Graphics3D) => Graphics3D) => {
            const px = await one.draw(new Scene3D().perspective({ position: [0, 0, 5], target: [0, 0, 0], fov: 40 }).tone({ mapping: null }).environment(grey(0)).indirect({ rays: true }).draw(laid(new Graphics3D()
                .box({ width: 0.5, height: 1.5, depth: 0.5, position: [-2.6, 0.4, 1], material: glow("#ffffff") }).box({ width: 0.2, height: 4, depth: 4, position: [2.2, 0, 1], material: matt("#d04020") }))));
            // Between the columns beside the seam, over a hundred rows.
            const column = (x: number) => Array.from({ length: 100 }, (_, i) => px[((i + 46) * SIZE + x) * 4]!).reduce((a, b) => a + b, 0) / 100;
            return Math.abs(column(SIZE / 2 + 1) - column(SIZE / 2 - 2));
        };
        const wall = { height: 4, depth: 0.2, material: matt("#ffffff") };
        const [whole, two] = [await step((g) => g.box({ ...wall, width: 5, position: [0, 0, 0] })),
            await step((g) => g.box({ ...wall, width: 2.7, position: [-1.35, 0, 0] }).box({ ...wall, width: 4, height: 2.3, position: [1.15, 0, 0], rotation: [0, 0, 90] }))];
        expect(two).toBeLessThan(whole + 0.5);
        one.free();
    });
});
