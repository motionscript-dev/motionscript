import { afterEach, describe, expect, it } from "vitest";
import {
    Buf, Env, Fog, Geo, Gpu, Graphics3D, Lighting, Mask, Mat, Post, Tex,
    type AssetManifest, type CompositionDocument, type NodeConstructor, type RenderIssue,
} from "@motionscript/core";
import { component3d, Types } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** User shaders and GPU programs in a 3D scene: each kind draws in a browser, and a simulation's frame is the same however it is reached. */

const VIEWPORT = { width: 96, height: 64 };
const FPS = 10;
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

async function open(component: unknown, stage: Record<string, unknown> = {}, seconds = 1) {
    const document_: CompositionDocument = comp(
        [
            node("bg", "rect", { width: "fill", height: "fill", fill: "#101418" }),
            node("view", "canvas3d", { shadows: false, width: "fill", height: "fill", fill: [], orbit: 90, elevation: 10, distance: 4, fov: 45, tone: null, ...stage }, null, 1),
            node("it", "probe", {}, "view"),
        ] as never,
        [],
        seconds,
    );
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: MANIFEST, nodes: { probe: component as NodeConstructor } });
    const canvas = document.createElement("canvas");
    canvas.width = VIEWPORT.width;
    canvas.height = VIEWPORT.height;
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: FPS, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const frame = async (n: number) => {
        const still = await session.image({ frame: { kind: "frame", frame: n }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
        c.drawImage(bitmap, 0, 0);
        return c.getImageData(0, 0, bitmap.width, bitmap.height).data;
    };
    return { session, issues, frame };
}

const at = (px: Uint8ClampedArray, x: number, y: number) => [...px.subarray((y * VIEWPORT.width + x) * 4, (y * VIEWPORT.width + x) * 4 + 3)];
const middle = (px: Uint8ClampedArray) => at(px, VIEWPORT.width / 2, VIEWPORT.height / 2);

const probe = (draw: (g3: Graphics3D, ctx: { environment(e: unknown): void; fog(f: unknown): void }) => void) =>
    component3d({ key: "probe", render: (ctx) => { const g3 = new Graphics3D(); draw(g3, ctx as never); ctx.draw(g3); } });

describe("3D user shaders", () => {
    it("draw a surface that gives its own colour, and one the scene lights", async () => {
        const own = await open(probe((g3) => g3.plane({ width: 4, height: 4, material: Mat.shader("struct Params { tint: vec3f }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(u.tint, 1.0); }", { uniforms: { tint: [1, 0, 0] } }) })));
        expect(middle(await own.frame(0))).toEqual([255, 0, 0]);
        expect(own.issues).toEqual([]);
        const lit = await open(probe((g3) => g3.plane({ width: 4, height: 4, material: Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.0, 1.0, 0.0); return s; }") })));
        const [r, g, b] = middle(await lit.frame(0));
        expect(g).toBeGreaterThan(r + 40);
        expect(g).toBeGreaterThan(b + 40);
        expect(lit.issues).toEqual([]);
    });

    it("send rays of their own to what is behind the camera", async () => {
        const seen = "trace(in.world, vec3f(0.0, 0.0, 1.0)).emission";
        const room = (material: unknown) => probe((g3) => g3.plane({ width: 4, height: 4, material: material as never }).box({ width: 9, height: 9, depth: 0.1, position: [0, 0, 6], material: Mat.lit({ fill: "#000000", emission: "#ff0000" }) }));
        const scripts: Record<string, [material: unknown, stage?: Record<string, unknown>]> = {
            shade: [Mat.shader(`fn shade(in: SurfaceIn) -> vec4f { return vec4f(${seen}, 1.0); }`)],
            surface: [Mat.shader(`fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.0); s.emission = ${seen}; return s; }`)],
            lighting: ["#ffffff", { lighting: { type: "shader", source: `fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return ${seen}; }` } }],
            post: ["#000000", { post: [Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(trace(vec3f(0.0), vec3f(0.0, 0.0, 1.0)).emission, 1.0); }")] }],
        };
        for (const [name, [material, stage]] of Object.entries(scripts)) {
            const one = await open(room(typeof material === "string" ? Mat.lit({ fill: material }) : material), stage);
            const [r, g] = middle(await one.frame(0));
            expect(one.issues, name).toEqual([]);
            expect(r, name).toBeGreaterThan(200);
            expect(g, name).toBeLessThan(60);
        }
    }, 120_000);

    it("say what surfaces do with light, a document's too, and where one is wrong", async () => {
        const source = "struct Params { tint: vec3f }\nfn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return s.color * u.tint; }";
        const plane = probe((g3) => g3.plane({ width: 4, height: 4 }));
        const stage = await open(plane, { lighting: { type: "shader", source, uniforms: { tint: [1, 0, 0] } } });
        expect(middle(await stage.frame(0))).toEqual([255, 0, 0]);
        expect(stage.issues).toEqual([]);
        const own = await open(probe((g3) => g3.plane({ width: 4, height: 4, lighting: Lighting.shader(source, { uniforms: { tint: [0, 0, 1] } }), coat: { amount: 0 } })), { lighting: { type: "unlit" } });
        expect(middle(await own.frame(0))).toEqual([0, 0, 255]);
        const wrong = await open(plane, { lighting: { type: "shader", source: source.replace("s.color", "s.colour") } });
        const real = await open(plane);
        expect(middle(await wrong.frame(0))).toEqual(middle(await real.frame(0)));
        expect(wrong.issues).toEqual([expect.objectContaining({ kind: "shader", message: expect.stringMatching(/line 2:/) })]);
    });

    it("shine by themselves", async () => {
        const plane = probe((g3) => g3.plane({ width: 4, height: 4, fill: "#ffffff", roughness: 1 }));
        const source = "struct Params { tint: vec3f }\nfn light(in: LightIn) -> Light { var l = new_light(in); l.color = u.tint; return l; }";
        const lit = (light: object) => open(plane, { environment: null, lights: [light] });
        const red = await lit({ type: "shader", source, position: [0, 0, 4], uniforms: { tint: [1, 0, 0] } });
        const [r, g, b] = middle(await red.frame(0));
        expect(r).toBeGreaterThan(100);
        expect(Math.max(g, b)).toBeLessThan(r / 2);
        expect(red.issues).toEqual([]);
        const wrong = await lit({ type: "shader", source: source.replace("u.tint", "u.tnt"), position: [0, 0, 4] });
        const dark = middle(await wrong.frame(0));
        expect(Math.max(...dark)).toBeLessThan(40);
        expect(wrong.issues).toEqual([expect.objectContaining({ kind: "shader", message: expect.stringMatching(/line 2:/) })]);
    });

    it("say where a layer lies, and where one is wrong", async () => {
        const half = "struct Params { cut: f32 }\nfn mask(in: SurfaceIn) -> f32 { return step(u.cut, in.local.x); }";
        const worn = (source: string) => open(probe((g3) => g3.plane({
            width: 8, height: 8, fill: "#ff0000", roughness: 1,
            layers: [{ material: { fill: "#0000ff", roughness: 1 }, mask: Mask.shader(source, { uniforms: { cut: 0 } }) }],
        })), { environment: null, lights: [{ type: "ambient", intensity: 1 }] });
        const sides = (px: Uint8ClampedArray) => [20, 76].map((x) => { const [r, , b] = at(px, x, 32); return r! > b! ? "red" : "blue"; });
        const right = await worn(half);
        expect(sides(await right.frame(0))).toEqual(["red", "blue"]);
        expect(right.issues).toEqual([]);
        const wrong = await worn(half.replace("u.cut", "u.cot"));
        expect(sides(await wrong.frame(0))).toEqual(["red", "red"]);
        expect(wrong.issues).toEqual([expect.objectContaining({ kind: "shader", message: expect.stringMatching(/line 2:/) })]);
    });

    it("turn the scene's light into the screen's, and ours does where one is wrong", async () => {
        const source = "struct Params { ink: vec3f }\nfn tone(in: ToneIn) -> vec3f { return u.ink * in.color.r; }";
        const plane = probe((g3) => g3.plane({ width: 8, height: 8, fill: "#ffffff", roughness: 1 }));
        const lit = (tone: object) => open(plane, { environment: null, lights: [{ type: "ambient", intensity: 1 }], tone });
        const blue = await lit({ type: "shader", source, uniforms: { ink: [0, 0, 1] } });
        const [r, g, b] = middle(await blue.frame(0));
        expect([r, g]).toEqual([0, 0]);
        expect(b).toBeGreaterThan(200);
        expect(blue.issues).toEqual([]);
        const wrong = await lit({ type: "shader", source: source.replace("in.color", "in.colour") });
        expect(middle(await wrong.frame(0))).toEqual(middle(await (await lit({ type: "neutral" })).frame(0)));
        expect(wrong.issues).toEqual([expect.objectContaining({ kind: "shader", message: expect.stringMatching(/line 2:/) })]);
    });

    it("move vertices", async () => {
        const moved = await open(probe((g3) => g3.plane({ width: 1, height: 1, material: Mat.shader("fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.x += 50.0; return v; }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0); }", { reach: 50 }) })));
        expect(middle(await moved.frame(0))).toEqual([0x10, 0x14, 0x18]);
    });

    it("read the scene behind, its depth, a sky and a mirror", async () => {
        const water = await open(probe((g3, ctx) => {
            ctx.environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return vec3f(0.0, 0.0, 1.0); }"));
            g3.plane({ width: 8, height: 8, position: [0, 0, -2], material: { lighting: { type: "unlit" } }, fill: "#00ff00" });
            g3.plane({ width: 8, height: 8, material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { let d = step(1.5, scene_depth(in.screen) - in.depth); return vec4f(reflection(in.screen).a * 0.0 + d, scene_color(in.screen).g, sky_light(in.normal, 0.0).b, 1.0); }", { mirror: true }) });
        }));
        expect(middle(await water.frame(0))).toEqual([255, 255, 255]);
        expect(water.issues).toEqual([]);
    });

    it("run post passes and bloom in linear light, and volumetric fog", async () => {
        const post = await open(probe((g3) => g3.plane({ width: 8, height: 8, material: { lighting: { type: "unlit" } }, fill: "#ffffff" })), { post: [Post.bloom({ threshold: 4 }), Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(in.color.r, 0.0, 0.0, 1.0); }")] });
        expect(middle(await post.frame(0))).toEqual([255, 0, 0]);
        const fog = await open(probe((g3, ctx) => {
            ctx.fog(Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 50.0; m.albedo = vec3f(0.0); m.emission = vec3f(0.0, 0.0, 1.0); return m; }"));
            g3.plane({ width: 8, height: 8, material: { lighting: { type: "unlit" } }, fill: "#ffffff" });
        }));
        const [r, , b] = middle(await fog.frame(0));
        expect(b).toBeGreaterThan(240);
        expect(r).toBeLessThan(20);
        expect([...post.issues, ...fog.issues]).toEqual([]);
    });

    it("hand values from a surface and from a lighting to a post pass", async () => {
        const source = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.data = vec4f(1.0, 0.0, 0.0, 0.0); return s; }";
        const plane = probe((g3) => g3.plane({ width: 4, height: 4, material: Mat.shader(source) }));
        const post = [Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(scene_data(in.uv).rg, in.data.b, 1.0); }")];
        const own = await open(plane, { post });
        expect(middle(await own.frame(0))).toEqual([255, 0, 0]);
        const relit = await open(plane, { post, lighting: Lighting.shader("fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { set_data(vec4f(0.0, s.data.r, 1.0, 0.0)); return s.color; }") });
        expect(middle(await relit.frame(0))).toEqual([0, 255, 255]);
        expect([...own.issues, ...relit.issues]).toEqual([]);
        const wrong = await open(probe((g3) => g3.plane({ width: 4, height: 4, material: Mat.shader("fn surface(in: SurfaceIn) -> Surface { set_data(vec4f(1.0)); return new_surface(in); }") })), { post });
        await wrong.frame(0);
        expect(JSON.stringify(wrong.issues)).toContain("s.data = ");
    });

    it("tell a post pass where each pixel is, and how to know there is nothing", async () => {
        const post = [Post.shader("fn post(in: PostIn) -> vec4f { let p = scene_world(in.uv); return vec4f(select(vec3f(0.0, 0.0, 1.0), abs(in.world - p) + vec3f(step(abs(p.z), 0.01), step(0.5, length(p)), 0.0), in.object != 0u), 1.0); }")];
        const one = await open(probe((g3) => g3.plane({ width: 1, height: 1, material: Mat.lit({ fill: "#ffffff" }) })), { post }), px = await one.frame(0);
        expect([middle(px), at(px, 2, 2), one.issues]).toEqual([[255, 0, 0], [0, 0, 255], []]);
    });

    it("lean a normal by a height", async () => {
        const source = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); let n = bump_normal(in, in.local.x); s.color = vec3f(0.0); s.emission = vec3f(step(abs(n.x + 0.7071), 0.02), step(abs(n.z - 0.7071), 0.02), 0.0); return s; }";
        const one = await open(probe((g3) => g3.plane({ width: 4, height: 4, material: Mat.shader(source) })), { environment: null });
        expect([middle(await one.frame(0)), one.issues]).toEqual([[255, 255, 0], []]);
    });

    it("draw the folds of an outline, and its edges only where they are named", async () => {
        const one = await open(probe((g3) => g3.box({ width: 1, height: 2, depth: 1, rotation: [0, 45, 0], material: Mat.lit({ fill: "#ffffff" }) })), { lighting: { type: "unlit" }, post: Post.outline({ color: "#0000ff", crease: { weight: 6 } }) }), px = await one.frame(0);
        expect([middle(px), one.issues]).toEqual([[0, 0, 255], []]);
    });

    it("read a generated texture, a computed buffer and a kernel's grid", async () => {
        const c = await open(probe((g3) => {
            const tex = Tex.shader("fn texel(in: TexelIn) -> vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }", { width: 16, height: 16 });
            const buf = Buf.compute("struct Element { value: f32 }\nfn element(i: u32, time: f32) -> Element { return Element(f32(i)); }", { count: 4 });
            const prog = Gpu.program({ textures: { grid: Gpu.grid([8, 8]) }, passes: [Gpu.kernel("@compute @workgroup_size(8, 8) fn fill(@builtin(global_invocation_id) id: vec3u) { store_grid(id.xy, vec4f(0.0, 0.0, 1.0, 1.0)); }", { over: "grid" })] });
            g3.plane({ width: 8, height: 8, material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(sample_tex(in.uv).r, buf[3].value / 3.0, sample_grid(in.uv).b, 1.0); }", { textures: { tex, grid: prog.textures.grid }, buffers: { buf } }) });
        }));
        expect(middle(await c.frame(0))).toEqual([255, 255, 255]);
        expect(c.issues).toEqual([]);
    });

    it("draw sorted particles and a mesh a program filled", async () => {
        const c = await open(probe((g3) => {
            const dots = Buf.compute("struct Element { position: vec3f, size: f32 }\nfn element(i: u32, time: f32) -> Element { return Element(vec3f(0.0, 0.0, f32(i) * -0.5), 4.0); }", { count: 5 });
            g3.particles({ count: 5, from: dots, sort: "depth", material: Mat.shader("fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position = billboard(in.position, dots[in.instance].position, dots[in.instance].size); v.color = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), in.instance == 0u); return v; }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(in.color, 1.0); }", { buffers: { dots }, transparent: true, depthWrite: false, depthTest: false, reach: 4 }) });
        }));
        // Back to front, the nearest (instance 0) is drawn last.
        expect(middle(await c.frame(0))).toEqual([255, 0, 0]);
        const mesh = await open(probe((g3) => {
            const p = Gpu.program({
                types: "struct V { position: vec3f, normal: vec3f, uv: vec2f }",
                buffers: { verts: Gpu.buffer({ type: "V", count: 3 }) },
                passes: [Gpu.kernel("@compute @workgroup_size(3) fn tri(@builtin(global_invocation_id) id: vec3u) { let p = array<vec3f, 3>(vec3f(-4.0, -4.0, 0.0), vec3f(4.0, -4.0, 0.0), vec3f(0.0, 6.0, 0.0)); verts[id.x] = V(p[id.x], vec3f(0.0, 0.0, 1.0), vec2f(0.0)); }", { over: "verts" })],
            });
            g3.mesh(Geo.gpu({ vertices: p.buffers.verts }), { material: Mat.lit({ lighting: { type: "unlit" }, fill: "#ff00ff" }) });
        }));
        expect(middle(await mesh.frame(0))).toEqual([255, 0, 255]);
        expect([...c.issues, ...mesh.issues]).toEqual([]);
    });

    it("say what a shader got wrong, with its place and node, and draw the rest", async () => {
        const c = await open(probe((g3) => {
            g3.plane({ width: 8, height: 8, material: { lighting: { type: "unlit" } }, fill: "#00ff00" });
            g3.plane({ width: 1, height: 1, position: [0, 0, 1], material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f {\n    return nope;\n}") });
        }));
        expect(middle(await c.frame(0))).toEqual([0, 255, 0]);
        expect(c.issues.map((i) => [i.kind, i.nodeId, i.message.includes("line 2")])).toEqual([["shader", "it", true]]);
    });

    it("give a simulation's frame the same pixels played, scrubbed back to and jumped to", async () => {
        const drift = component3d({
            key: "probe",
            state: { push: Types.number(1) },
            render: (ctx, s) => {
                const sim = Gpu.sim({
                    step: 1 / 30, checkpoint: 0.2, seed: 7,
                    types: "struct P { position: vec3f, speed: f32 }",
                    buffers: { ps: Gpu.buffer({ type: "P", count: 100 }) },
                    uniforms: { push: s.push },
                    init: [Gpu.kernel("@compute @workgroup_size(64) fn seed(@builtin(global_invocation_id) id: vec3u) { ps[id.x] = P(vec3f(hash(vec2f(f32(id.x), clock.seed)) * 2.0 - 1.0, 0.0, 0.0), hash(vec2f(f32(id.x), 2.0))); }", { over: "ps" })],
                    passes: [Gpu.kernel("struct Params { push: f32 }\n@compute @workgroup_size(64) fn go(@builtin(global_invocation_id) id: vec3u) { ps[id.x].position.y += (ps[id.x].speed - 0.5) * u.push * clock.dt * 2.0; }", { over: "ps" })],
                });
                const ps = sim.buffers.ps;
                ctx.draw(new Graphics3D().particles({ count: 100, material: Mat.shader("fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position = billboard(in.position, ps[in.instance].position, 0.15); return v; }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0); }", { buffers: { ps }, reach: 3 }) }));
            },
        });
        const c = await open(drift);
        const frames: Record<string, string> = {};
        const key = (px: Uint8ClampedArray) => px.join();
        const cold = key(await c.frame(8));
        for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8]) frames[n] = key(await c.frame(n));
        expect(frames[8]).toBe(cold);
        expect(key(await c.frame(3))).toBe(frames[3]);
        expect(frames[3]).not.toBe(frames[8]);
        expect(c.issues).toEqual([]);
    });

    it("let a kernel ask a surface for its nearest point and for what a ray meets", async () => {
        // A floor at y = -0.5 under the middle of the picture: green where both answers are right.
        const ask = component3d({
            key: "probe",
            render: (ctx) => {
                const land = Geo.parametric({ segments: 8, vertex: (u: number, v: number) => [v * 4 - 2, 0, u * 4 - 2] });
                const p = Gpu.program({
                    buffers: { ok: Gpu.buffer({ type: "vec4f", count: 1 }) },
                    inputs: { surfaces: { land: { geometry: land, position: [0, -0.5, 0], rotation: [0, 30, 0] } } },
                    passes: [Gpu.kernel(`@compute @workgroup_size(1) fn go() {
    let p = vec3f(0.3, 0.2, 0.1);
    let n = nearest_land(p, 1.0);
    let t = trace_land(p, vec3f(0.0, -2.0, 0.0));
    let same = distance(n.position, t.position) < 1e-4 && abs(n.distance - 0.7) < 1e-4 && abs(t.distance - 0.7) < 1e-4;
    let none = !nearest_land(p, 0.5).hit && !trace_land(p, vec3f(0.0, 1.0, 0.0)).hit;
    ok[0] = vec4f(select(1.0, 0.0, n.hit && t.hit && same && none && abs(n.normal.y) > 0.999 && n.front == (n.normal.y > 0.0)), 1.0, 0.0, 1.0);
}`, { over: "ok" })],
                });
                ctx.draw(new Graphics3D().plane({ width: 4, height: 4, material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return ok[0]; }", { buffers: { ok: p.buffers.ok } }) }));
            },
        });
        const c = await open(ask);
        expect(middle(await c.frame(0))).toEqual([0, 255, 0]);
        expect(c.issues).toEqual([]);
    });
});
